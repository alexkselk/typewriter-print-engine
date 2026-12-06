
import { IncomingMessage, ServerResponse } from 'http';
import { CreateJobInput, JobManager } from '../../jobs/jobManager';
import { PrintPipeline } from '../../core/printPipeline';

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

async function readJson(request: IncomingMessage): Promise<unknown> {
    const chunks: Buffer[] = [];
    let size = 0;

    for await (const chunk of request) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        size += buffer.length;

        if (size > 10 * 1024 * 1024) {
            throw new Error('Request body is too large.');
        }

        chunks.push(buffer);
    }

    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function handleJobsRequest(
    request: IncomingMessage,
    response: ServerResponse,
    jobManager: JobManager,
    pipeline: PrintPipeline,
    pathname: string
): Promise<void> {
    if (request.method === 'POST' && pathname === '/api/v1/jobs') {
        let input: CreateJobInput;

        try {
            input = await readJson(request) as CreateJobInput;
        } catch {
            sendJson(response, 400, {
                error: 'Invalid JSON request body.'
            });
            return;
        }

        try {
            const createdJob = jobManager.create(input);

            response.setHeader(
                'Location',
                `/api/v1/jobs/${createdJob.id}`
            );

            response.once('finish', () => {
                setImmediate(() => {
                    void pipeline.process(createdJob.id).catch(() => {
                        // Processing errors are stored in the job state.
                    });
                });
            });

            sendJson(response, 202, createdJob);
        } catch (error) {
            sendJson(response, 400, {
                error: error instanceof Error
                    ? error.message
                    : 'Invalid job.'
            });
        }

        return;
    }

    const printMatch = pathname.match(
        /^\/api\/v1\/jobs\/([^/]+)\/print$/
    );

    if (printMatch && request.method === 'POST') {
        const jobId = decodeURIComponent(printMatch[1]);

        try {
            const job = pipeline.startPrint(jobId);

            response.setHeader(
                'Location',
                `/api/v1/jobs/${jobId}`
            );

            sendJson(response, 202, job);
        } catch (error) {
            const message = error instanceof Error
                ? error.message
                : 'Unable to start printing.';

            const statusCode = message.startsWith('Job not found:')
                ? 404
                : 409;

            sendJson(response, statusCode, { error: message });
        }

        return;
    }

    const match = pathname.match(/^\/api\/v1\/jobs\/([^/]+)$/);

    if (!match) {
        sendJson(response, 404, { error: 'Not Found' });
        return;
    }

    const jobId = decodeURIComponent(match[1]);

    if (request.method === 'GET') {
        const job = jobManager.get(jobId);

        if (!job) {
            sendJson(response, 404, {
                error: 'Job not found.'
            });
            return;
        }

        sendJson(response, 200, job);
        return;
    }

    if (request.method === 'DELETE') {
        try {
            const job = jobManager.cancel(jobId);
            sendJson(response, 200, job);
        } catch (error) {
            const message = error instanceof Error
                ? error.message
                : 'Unable to cancel job.';

            const statusCode = message.startsWith('Job not found:')
                ? 404
                : 409;

            sendJson(response, statusCode, { error: message });
        }

        return;
    }

    response.setHeader('Allow', 'GET, POST, DELETE');
    sendJson(response, 405, {
        error: 'Method Not Allowed'
    });
}
