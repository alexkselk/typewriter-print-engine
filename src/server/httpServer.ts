
import {
    createServer,
    IncomingMessage,
    Server,
    ServerResponse
} from 'http';

import { JobManager } from '../jobs/jobManager';
import { PrintPipeline } from '../core/printPipeline';
import { RuntimeManager } from '../runtime/runtimeManager';
import { getStatus } from './routes/status';
import { handleJobsRequest } from './routes/jobs';

export interface HttpServerOptions {
    host: string;
    port: number;
    jobManager: JobManager;
    pipeline: PrintPipeline;
    runtimeManager: RuntimeManager;
}

export interface HttpServerHandle {
    port: number;
    close(): Promise<void>;
}

function sendJson(
    response: ServerResponse,
    statusCode: number,
    body: unknown
): void {
    const payload = JSON.stringify(body);

    response.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload),
        'Cache-Control': 'no-store'
    });

    response.end(payload);
}

function handleRuntimeEvents(
    response: ServerResponse,
    runtimeManager: RuntimeManager,
    componentId: string
): void {
    try {
        const initialSnapshot = runtimeManager.getSnapshot(componentId);

        response.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            'Connection': 'keep-alive',
            'X-Accel-Buffering': 'no'
        });

        response.write(
            `data: ${JSON.stringify(initialSnapshot)}\n\n`
        );

        const unsubscribe = runtimeManager.subscribe(snapshot => {
            if (snapshot.componentId !== componentId) {
                return;
            }

            if (response.destroyed || response.writableEnded) {
                return;
            }

            response.write(
                `data: ${JSON.stringify(snapshot)}\n\n`
            );
        });

        response.once('close', unsubscribe);
    } catch (error) {
        sendJson(response, 404, {
            error: error instanceof Error
                ? error.message
                : 'Runtime component not found.'
        });
    }
}

function createRequestHandler(
    jobManager: JobManager,
    pipeline: PrintPipeline,
    runtimeManager: RuntimeManager
) {
    return async (
        request: IncomingMessage,
        response: ServerResponse
    ): Promise<void> => {
        const method = request.method ?? 'GET';

        const requestUrl = new URL(
            request.url ?? '/',
            'http://127.0.0.1'
        );

        if (
            method === 'GET' &&
            requestUrl.pathname === '/api/v1/status'
        ) {
            sendJson(response, 200, getStatus());
            return;
        }

        const runtimeEventsMatch = requestUrl.pathname.match(
            /^\/api\/v1\/runtime\/([a-zA-Z0-9_-]+)\/events$/
        );

        if (method === 'GET' && runtimeEventsMatch) {
            handleRuntimeEvents(
                response,
                runtimeManager,
                runtimeEventsMatch[1]
            );
            return;
        }

        const runtimeMatch = requestUrl.pathname.match(
            /^\/api\/v1\/runtime\/([a-zA-Z0-9_-]+)$/
        );

        if (runtimeMatch) {
            const componentId = runtimeMatch[1];

            if (method === 'GET') {
                try {
                    sendJson(
                        response,
                        200,
                        runtimeManager.getSnapshot(componentId)
                    );
                } catch (error) {
                    sendJson(response, 404, {
                        error: error instanceof Error
                            ? error.message
                            : 'Runtime component not found.'
                    });
                }

                return;
            }

            if (method === 'POST') {
                try {
                    const result = await runtimeManager.ensure(componentId);

                    sendJson(response, 200, {
                        ...runtimeManager.getSnapshot(componentId),
                        executablePath: result
                    });
                } catch (error) {
                    sendJson(response, 500, {
                        error: error instanceof Error
                            ? error.message
                            : 'Runtime installation failed.'
                    });
                }

                return;
            }

            if (method === 'DELETE') {
                try {
                    await runtimeManager.remove(componentId);

                    sendJson(
                        response,
                        200,
                        runtimeManager.getSnapshot(componentId)
                    );
                } catch (error) {
                    sendJson(response, 500, {
                        error: error instanceof Error
                            ? error.message
                            : 'Runtime removal failed.'
                    });
                }

                return;
            }
        }

        if (
            method === 'GET' &&
            requestUrl.pathname === '/api/v1/printers'
        ) {
            try {
                sendJson(response, 200, {
                    printers: await pipeline.listPrinters()
                });
            } catch (error) {
                sendJson(response, 500, {
                    error: error instanceof Error
                        ? error.message
                        : 'Unable to retrieve printers.'
                });
            }

            return;
        }

        if (
            requestUrl.pathname === '/api/v1/jobs' ||
            requestUrl.pathname.startsWith('/api/v1/jobs/')
        ) {
            await handleJobsRequest(
                request,
                response,
                jobManager,
                pipeline,
                requestUrl.pathname
            );

            return;
        }

        sendJson(response, 404, {
            error: 'Not Found',
            path: requestUrl.pathname
        });
    };
}

export function createHttpServer(
    options: HttpServerOptions
): Promise<HttpServerHandle> {
    return new Promise((resolve, reject) => {
        const server: Server = createServer(
            createRequestHandler(
                options.jobManager,
                options.pipeline,
                options.runtimeManager
            )
        );

        const onError = (error: Error): void => {
            server.removeListener('listening', onListening);
            reject(error);
        };

        const onListening = (): void => {
            server.removeListener('error', onError);

            const address = server.address();

            if (!address || typeof address === 'string') {
                server.close();

                reject(
                    new Error('Could not determine HTTP server port.')
                );

                return;
            }

            resolve({
                port: address.port,

                close: () => new Promise<void>(
                    (closeResolve, closeReject) => {
                        server.close(error => {
                            if (error) {
                                closeReject(error);
                            } else {
                                closeResolve();
                            }
                        });
                    }
                )
            });
        };

        server.once('error', onError);
        server.once('listening', onListening);
        server.listen(options.port, options.host);
    });
}
