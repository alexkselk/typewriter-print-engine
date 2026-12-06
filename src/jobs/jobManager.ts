
import { randomUUID } from 'crypto';

export type JobStatus =
    | 'created'
    | 'processing'
    | 'rendering'
    | 'ready'
    | 'printing'
    | 'completed'
    | 'cancelled'
    | 'failed';

export type DocumentFormat = 'text' | 'pdf' | 'markdown';

export interface JobDocument {
    content?: string;
    format: DocumentFormat;
    filePath?: string;
    sourceDirectory?: string;
}

export interface PrintOptions {
    printerName?: string;
    copies?: number;
    pageRange?: string;
    orientation?: 'portrait' | 'landscape';
    paperSize?: string;
    colorMode?: 'color' | 'monochrome';
}

export interface CreateJobInput {
    document: JobDocument;
    rendererId?: string;
    profileId?: string;
    printOptions?: PrintOptions;
}

export interface JobError {
    code: string;
    message: string;
}

export interface PrintJob {
    id: string;
    status: JobStatus;
    format: DocumentFormat;
    rendererId?: string;
    profileId?: string;
    printOptions: PrintOptions;
    createdAt: string;
    updatedAt: string;
    error?: JobError;
}

interface JobRecord {
    job: PrintJob;
    document: JobDocument;
}

const TERMINAL_STATUSES: JobStatus[] = [
    'completed',
    'cancelled',
    'failed'
];

const ALLOWED_TRANSITIONS: Record<JobStatus, JobStatus[]> = {
    created: ['processing', 'cancelled', 'failed'],
    processing: ['rendering', 'cancelled', 'failed'],
    rendering: ['ready', 'cancelled', 'failed'],
    ready: ['printing', 'cancelled', 'failed'],
    printing: ['completed', 'cancelled', 'failed'],
    completed: [],
    cancelled: [],
    failed: []
};

const SUPPORTED_PAPER_SIZES = [
    'A3',
    'A4',
    'A5',
    'B4',
    'B5',
    'LETTER',
    'LEGAL',
    'EXECUTIVE',
    'TABLOID'
];

export class JobManager {
    private readonly jobs = new Map<string, JobRecord>();

    create(input: CreateJobInput): PrintJob {
        this.validateInput(input);

        const now = new Date().toISOString();

        const job: PrintJob = {
            id: randomUUID(),
            status: 'created',
            format: input.document.format,
            rendererId: input.rendererId,
            profileId: input.profileId,
            printOptions: { ...input.printOptions },
            createdAt: now,
            updatedAt: now
        };

        this.jobs.set(job.id, {
            job,
            document: { ...input.document }
        });

        return this.cloneJob(job);
    }

    get(jobId: string): PrintJob | undefined {
        const record = this.jobs.get(jobId);

        return record
            ? this.cloneJob(record.job)
            : undefined;
    }

    getDocument(jobId: string): JobDocument | undefined {
        const record = this.jobs.get(jobId);

        return record
            ? { ...record.document }
            : undefined;
    }

    cancel(jobId: string): PrintJob {
        const record = this.jobs.get(jobId);

        if (!record) {
            throw new Error(`Job not found: ${jobId}`);
        }

        if (record.job.status === 'printing') {
            throw new Error(
                'Job cannot be cancelled after printing has started.'
            );
        }

        return this.transition(jobId, 'cancelled');
    }

    transition(
        jobId: string,
        nextStatus: JobStatus,
        error?: JobError
    ): PrintJob {
        const record = this.jobs.get(jobId);

        if (!record) {
            throw new Error(`Job not found: ${jobId}`);
        }

        const currentStatus = record.job.status;

        if (!ALLOWED_TRANSITIONS[currentStatus].includes(nextStatus)) {
            throw new Error(
                `Invalid job transition: ${currentStatus} -> ${nextStatus}`
            );
        }

        if (nextStatus === 'failed' && !error) {
            throw new Error(
                'An error description is required for failed jobs.'
            );
        }

        record.job.status = nextStatus;
        record.job.updatedAt = new Date().toISOString();

        if (nextStatus === 'failed') {
            record.job.error = error;
        }

        return this.cloneJob(record.job);
    }

    list(): PrintJob[] {
        return Array.from(this.jobs.values(), ({ job }) =>
            this.cloneJob(job)
        );
    }

    removeCompleted(): number {
        let removed = 0;

        for (const [id, record] of this.jobs) {
            if (TERMINAL_STATUSES.includes(record.job.status)) {
                this.jobs.delete(id);
                removed++;
            }
        }

        return removed;
    }

    private validateInput(input: CreateJobInput): void {
        if (!input || typeof input !== 'object') {
            throw new Error('Invalid job input.');
        }

        if (!input.document || typeof input.document !== 'object') {
            throw new Error('Invalid job document.');
        }

        const document = input.document;

        if (
            document.format !== 'text' &&
            document.format !== 'pdf' &&
            document.format !== 'markdown'
        ) {
            throw new Error(
                `Unsupported document format: ${document.format}`
            );
        }

        if (
            document.format === 'text' ||
            document.format === 'markdown'
        ) {
            if (
                typeof document.content !== 'string' ||
                document.content.length === 0
            ) {
                throw new Error(
                    `${document.format} document content must be a non-empty string.`
                );
            }
        }

        if (document.format === 'pdf') {
            if (
                typeof document.filePath !== 'string' ||
                document.filePath.trim().length === 0
            ) {
                throw new Error(
                    'PDF document requires an absolute file path.'
                );
            }

            if (!require('path').isAbsolute(document.filePath)) {
                throw new Error('PDF file path must be absolute.');
            }
        }

        if (
            document.sourceDirectory !== undefined &&
            (
                typeof document.sourceDirectory !== 'string' ||
                document.sourceDirectory.trim().length === 0 ||
                !require('path').isAbsolute(document.sourceDirectory)
            )
        ) {
            throw new Error(
                'Document source directory must be an absolute path.'
            );
        }

        const options = input.printOptions;

        if (options !== undefined && (
            typeof options !== 'object' || options === null
        )) {
            throw new Error('Invalid print options.');
        }

        if (
            options?.printerName !== undefined &&
            (
                typeof options.printerName !== 'string' ||
                options.printerName.trim().length === 0
            )
        ) {
            throw new Error('Printer name must be a non-empty string.');
        }

        if (
            options?.copies !== undefined &&
            (
                !Number.isInteger(options.copies) ||
                options.copies < 1 ||
                options.copies > 32767
            )
        ) {
            throw new Error(
                'Copies must be an integer between 1 and 32767.'
            );
        }

        if (
            options?.orientation !== undefined &&
            options.orientation !== 'portrait' &&
            options.orientation !== 'landscape'
        ) {
            throw new Error('Unsupported page orientation.');
        }

        if (
            options?.paperSize !== undefined &&
            !SUPPORTED_PAPER_SIZES.includes(
                options.paperSize.toUpperCase()
            )
        ) {
            throw new Error(
                `Unsupported paper size: ${options.paperSize}`
            );
        }

        if (
            options?.colorMode !== undefined &&
            options.colorMode !== 'color' &&
            options.colorMode !== 'monochrome'
        ) {
            throw new Error('Unsupported color mode.');
        }

        if (
            options?.pageRange !== undefined &&
            typeof options.pageRange !== 'string'
        ) {
            throw new Error('Page range must be a string.');
        }
    }

    private cloneJob(job: PrintJob): PrintJob {
        return {
            ...job,
            printOptions: { ...job.printOptions },
            error: job.error ? { ...job.error } : undefined
        };
    }
}
