
import { JobManager, PrintJob } from '../jobs/jobManager';
import {
    PrintAdapter,
    PrinterInfo
} from '../platform/printAdapter';
import {
    PlainTextRenderer,
    RenderedDocument
} from '../renderers/plainTextRenderer';

export class PrintPipeline {
    private readonly renderer = new PlainTextRenderer();
    private readonly renderedDocuments = new Map<string, RenderedDocument>();

    constructor(
        private readonly jobManager: JobManager,
        private readonly printAdapter: PrintAdapter
    ) {}

    listPrinters(): PrinterInfo[] {
        return this.printAdapter.listPrinters();
    }

    async process(jobId: string): Promise<PrintJob> {
        const job = this.jobManager.get(jobId);

        if (!job) {
            throw new Error(`Job not found: ${jobId}`);
        }

        try {
            this.jobManager.transition(jobId, 'processing');

            const document = this.jobManager.getDocument(jobId);

            if (!document) {
                throw new Error('Job document not found.');
            }

            if (document.format !== 'text') {
                throw new Error(
                    `Unsupported format for Plain Text Renderer: ${document.format}`
                );
            }

            this.jobManager.transition(jobId, 'rendering');

            const rendered = this.renderer.render({
                content: document.content
            });

            this.renderedDocuments.set(jobId, rendered);

            return this.jobManager.transition(jobId, 'ready');
        } catch (error) {
            const currentJob = this.jobManager.get(jobId);

            if (
                currentJob &&
                currentJob.status !== 'failed' &&
                currentJob.status !== 'cancelled'
            ) {
                return this.jobManager.transition(jobId, 'failed', {
                    code: 'PROCESSING_FAILED',
                    message: error instanceof Error
                        ? error.message
                        : 'Unknown processing error.'
                });
            }

            throw error;
        }
    }

    async print(jobId: string): Promise<PrintJob> {
        const job = this.jobManager.get(jobId);

        if (!job) {
            throw new Error(`Job not found: ${jobId}`);
        }

        if (job.status !== 'ready') {
            throw new Error(
                `Job cannot be printed in state: ${job.status}`
            );
        }

        if (job.printOptions.pageRange) {
            throw new Error(
                'Page range is not supported by the current Windows text backend.'
            );
        }

        const rendered = this.renderedDocuments.get(jobId);

        if (!rendered) {
            throw new Error('Rendered document not found.');
        }

        this.jobManager.transition(jobId, 'printing');

        try {
            const result = this.printAdapter.print({
                content: rendered.content.toString('utf8'),
                printerName: job.printOptions.printerName,
                copies: job.printOptions.copies,
                orientation: job.printOptions.orientation,
                paperSize: job.printOptions.paperSize,
                colorMode: job.printOptions.colorMode
            });

            if (result.status === 'cancelled') {
                return this.jobManager.transition(jobId, 'cancelled');
            }

            return this.jobManager.transition(jobId, 'completed');
        } catch (error) {
            return this.jobManager.transition(jobId, 'failed', {
                code: 'PRINT_FAILED',
                message: error instanceof Error
                    ? error.message
                    : 'Unknown printing error.'
            });
        }
    }

    getRenderedDocument(jobId: string): RenderedDocument | undefined {
        return this.renderedDocuments.get(jobId);
    }
}
