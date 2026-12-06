
import { createHttpServer, HttpServerHandle } from '../server/httpServer';
import { JobManager } from '../jobs/jobManager';
import { RuntimeManager } from '../runtime/runtimeManager';
import { ChromiumRuntime } from '../runtime/components/chromiumRuntime';
import { PdfiumRuntime } from '../runtime/components/pdfiumRuntime';
import { PrintPipeline } from './printPipeline';

export interface EngineOptions {
    host?: string;
    port?: number;
    runtimePath?: string;
}

export class PrintEngine {
    private httpServer: HttpServerHandle | undefined;

    private readonly jobManager = new JobManager();
    readonly runtimeManager: RuntimeManager;
    private readonly pipeline: PrintPipeline;

    constructor(private readonly options: EngineOptions = {}) {
        if (!options.runtimePath) {
            throw new Error(
                'Runtime path must be provided when creating PrintEngine.'
            );
        }

        this.runtimeManager = new RuntimeManager(options.runtimePath);

        this.runtimeManager.register(new ChromiumRuntime());
        this.runtimeManager.register(new PdfiumRuntime());

        this.pipeline = new PrintPipeline(
            this.jobManager,
            this.runtimeManager
        );
    }

    async start(): Promise<{ host: string; port: number }> {
        if (this.httpServer) {
            throw new Error('Print Engine is already running.');
        }

        const host = this.options.host ?? '127.0.0.1';
        const port = this.options.port ?? 0;

        this.httpServer = await createHttpServer({
            host,
            port,
            jobManager: this.jobManager,
            pipeline: this.pipeline,
            runtimeManager: this.runtimeManager
        });

        return {
            host,
            port: this.httpServer.port
        };
    }

    async stop(): Promise<void> {
        if (!this.httpServer) {
            return;
        }

        const server = this.httpServer;
        this.httpServer = undefined;

        await server.close();
    }
}
