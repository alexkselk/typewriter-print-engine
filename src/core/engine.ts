
import { createHttpServer, HttpServerHandle } from '../server/httpServer';
import { JobManager } from '../jobs/jobManager';
import { createPrintAdapter } from '../platform';
import { PrintPipeline } from './printPipeline';

export interface EngineOptions {
    host?: string;
    port?: number;
}

export class PrintEngine {
    private httpServer: HttpServerHandle | undefined;

    private readonly jobManager = new JobManager();
    private readonly printAdapter = createPrintAdapter();
    private readonly pipeline = new PrintPipeline(
        this.jobManager,
        this.printAdapter
    );

    constructor(private readonly options: EngineOptions = {}) {}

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
            pipeline: this.pipeline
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
