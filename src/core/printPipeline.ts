
import * as fs from 'fs/promises';
import * as path from 'path';
import { Worker } from 'worker_threads';

import { JobManager, PrintJob } from '../jobs/jobManager';
import { RuntimeManager } from '../runtime/runtimeManager';

import {
    PrintRequest,
    PrintResult,
    PrinterInfo
} from '../platform/printAdapter';

import {
    PlainTextRenderer,
    RenderedDocument
} from '../renderers/plainTextRenderer';

import { MarkdownRenderer } from '../renderers/markdownRenderer';

type WorkerRequest =
    | {
        operation: 'listPrinters';
    }
    | {
        operation: 'print';
        request: PrintRequest;
    };

interface WorkerResponse {
    success: boolean;
    printers?: PrinterInfo[];
    result?: PrintResult;
    error?: string;
}

export class PrintPipeline {
    private readonly renderer = new PlainTextRenderer();
    private readonly markdownRenderer = new MarkdownRenderer();

    private readonly renderedDocuments =
        new Map<string, RenderedDocument>();

    private readonly printRequests =
        new Map<string, PrintRequest>();

    private readonly temporaryDirectories =
        new Map<string, string>();

    constructor(
        private readonly jobManager: JobManager,
        private readonly runtimeManager: RuntimeManager
    ) {}

    async listPrinters(): Promise<PrinterInfo[]> {
        const response = await this.runWorker({
            operation: 'listPrinters'
        });

        if (!response.printers) {
            throw new Error('Unable to retrieve printers.');
        }

        return response.printers;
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

            this.jobManager.transition(jobId, 'rendering');

            if (document.format === 'pdf') {
                if (!document.filePath) {
                    throw new Error(
                        'PDF document does not contain a file path.'
                    );
                }

                const absolutePdfPath = path.resolve(
                    document.filePath
                );

                const pdfiumDllPath =
                    await this.runtimeManager.ensure('pdfium');

                this.printRequests.set(jobId, {
                    format: 'pdf',
                    filePath: absolutePdfPath,
                    pdfiumDllPath,
                    printerName: job.printOptions.printerName,
                    copies: job.printOptions.copies,
                    orientation: job.printOptions.orientation,
                    paperSize: job.printOptions.paperSize,
                    colorMode: job.printOptions.colorMode
                });
            } else if (document.format === 'markdown') {
                if (typeof document.content !== 'string') {
                    throw new Error(
                        'Markdown document content is missing.'
                    );
                }

                const chromiumExecutablePath =
                    await this.runtimeManager.ensure('chromium');

                const rendered = await this.markdownRenderer.render({
                    content: document.content,
                    executablePath: chromiumExecutablePath,
                    sourceDirectory: document.sourceDirectory,
                    paperSize: job.printOptions.paperSize,
                    orientation: job.printOptions.orientation
                });

                this.temporaryDirectories.set(
                    jobId,
                    rendered.temporaryDirectory
                );

                const pdfiumDllPath =
                    await this.runtimeManager.ensure('pdfium');

                this.printRequests.set(jobId, {
                    format: 'pdf',
                    filePath: rendered.pdfPath,
                    pdfiumDllPath,
                    printerName: job.printOptions.printerName,
                    copies: job.printOptions.copies,
                    orientation: job.printOptions.orientation,
                    paperSize: job.printOptions.paperSize,
                    colorMode: job.printOptions.colorMode
                });
            } else {
                if (typeof document.content !== 'string') {
                    throw new Error(
                        'Text document content is missing.'
                    );
                }

                const rendered = this.renderer.render({
                    content: document.content
                });

                this.renderedDocuments.set(jobId, rendered);

                this.printRequests.set(jobId, {
                    format: 'text',
                    content: rendered.content.toString('utf8'),
                    printerName: job.printOptions.printerName,
                    copies: job.printOptions.copies,
                    orientation: job.printOptions.orientation,
                    paperSize: job.printOptions.paperSize,
                    colorMode: job.printOptions.colorMode
                });
            }

            return this.jobManager.transition(jobId, 'ready');
        } catch (error) {
            await this.cleanupTemporaryDirectory(jobId);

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
                'Page range is not supported by the current print backend.'
            );
        }

        const request = this.printRequests.get(jobId);

        if (!request) {
            throw new Error('Prepared print request not found.');
        }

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
            const response = await this.runWorker({
                operation: 'print',
                request
            });

            if (!response.result) {
                throw new Error(
                    'Print worker returned no result.'
                );
            }

            const currentJob = this.jobManager.get(jobId);

            if (!currentJob || currentJob.status !== 'printing') {
                return;
            }

            if (response.result.status === 'cancelled') {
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
        } finally {
            this.printRequests.delete(jobId);
            this.renderedDocuments.delete(jobId);
            await this.cleanupTemporaryDirectory(jobId);
        }
    }

    private async cleanupTemporaryDirectory(
        jobId: string
    ): Promise<void> {
        const directory = this.temporaryDirectories.get(jobId);

        if (!directory) {
            return;
        }

        this.temporaryDirectories.delete(jobId);

        await fs.rm(directory, {
            recursive: true,
            force: true
        }).catch(error => {
            process.stderr.write(
                `Could not remove temporary print directory: ${String(error)}\n`
            );
        });
    }

    private runWorker(
        request: WorkerRequest
    ): Promise<WorkerResponse> {
        return new Promise((resolve, reject) => {
            const worker = new Worker(
                path.resolve(__dirname, 'printWorker.js'),
                {
                    workerData: request
                }
            );

            let settled = false;

            worker.once('message', (message: WorkerResponse) => {
                if (settled) {
                    return;
                }

                settled = true;

                if (message.success) {
                    resolve(message);
                } else {
                    reject(
                        new Error(
                            message.error ?? 'Print worker failed.'
                        )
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

    getRenderedDocument(
        jobId: string
    ): RenderedDocument | undefined {
        return this.renderedDocuments.get(jobId);
    }
}
