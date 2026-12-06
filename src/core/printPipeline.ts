
import * as path from 'path';
import { Worker } from 'worker_threads';

import { JobManager, PrintJob } from '../jobs/jobManager';
import {
    PrintAdapter,
    PrintRequest,
    PrintResult,
    PrinterInfo
} from '../platform/printAdapter';
import {
    PlainTextRenderer,
    RenderedDocument
} from '../renderers/plainTextRenderer';

interface WorkerResponse {
    success: boolean;
    result?: PrintResult;
    error?: string;
}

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

    startPrint(jobId: string): PrintJob {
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

        const request: PrintRequest = {
            content: rendered.content.toString('utf8'),
            printerName: job.printOptions.printerName,
            copies: job.printOptions.copies,
            orientation: job.printOptions.orientation,
            paperSize: job.printOptions.paperSize,
            colorMode: job.printOptions.colorMode
        };

        const printingJob = this.jobManager.transition(
            jobId,
            'printing'
        );

        void this.executePrint(jobId, request);

        return printingJob;
    }

    private async executePrint(
        jobId: string,
        request: PrintRequest
    ): Promise<void> {
        try {
            const result = await this.runPrintWorker(request);
            const currentJob = this.jobManager.get(jobId);

            if (!currentJob || currentJob.status !== 'printing') {
                return;
            }

            if (result.status === 'cancelled') {
                this.jobManager.transition(jobId, 'cancelled');
                return;
            }

            this.jobManager.transition(jobId, 'completed');
        } catch (error) {
            const currentJob = this.jobManager.get(jobId);

            if (!currentJob || currentJob.status !== 'printing') {
                return;
            }

            this.jobManager.transition(jobId, 'failed', {
                code: 'PRINT_FAILED',
                message: error instanceof Error
                    ? error.message
                    : 'Unknown printing error.'
            });
        }
    }

    private runPrintWorker(
        request: PrintRequest
    ): Promise<PrintResult> {
        return new Promise((resolve, reject) => {
            const worker = new Worker(
                path.resolve(__dirname, 'printWorker.js'),
                {
                    workerData: { request }
                }
            );

            let settled = false;

            worker.once('message', (message: WorkerResponse) => {
                if (settled) {
                    return;
                }

                settled = true;

                if (message.success && message.result) {
                    resolve(message.result);
                } else {
                    reject(
                        new Error(message.error ?? 'Printing failed.')
                    );
                }
            });

            worker.once('error', error => {
                if (settled) {
                    return;
                }

                settled = true;
                reject(error);
            });

            worker.once('exit', code => {
                if (settled) {
                    return;
                }

                settled = true;

                reject(
                    new Error(
                        `Print worker exited without a result. Exit code: ${code}`
                    )
                );
            });
        });
    }

    getRenderedDocument(jobId: string): RenderedDocument | undefined {
        return this.renderedDocuments.get(jobId);
    }
}
