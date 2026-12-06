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

export type DocumentFormat = 'markdown' | 'text' | 'code';

export interface JobDocument {
    content: string;
    format: DocumentFormat;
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
    printing: ['completed', 'failed'],
    completed: [],
    cancelled: [],
    failed: []
};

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
            printOptions: input.printOptions ?? {},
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

        if (!record) {
            return undefined;
        }

        return this.cloneJob(record.job);
    }

    getDocument(jobId: string): JobDocument | undefined {
        const record = this.jobs.get(jobId);

        if (!record) {
            return undefined;
        }

        return { ...record.document };
    }

    cancel(jobId: string): PrintJob {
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
        const allowed = ALLOWED_TRANSITIONS[currentStatus];

        if (!allowed.includes(nextStatus)) {
            throw new Error(
                `Invalid job transition: ${currentStatus} -> ${nextStatus}`
            );
        }

        if (nextStatus === 'failed' && !error) {
            throw new Error('An error description is required for failed jobs.');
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
        if (!input.document || typeof input.document.content !== 'string') {
            throw new Error('Job document content must be a string.');
        }

        if (input.document.content.length === 0) {
            throw new Error('Job document cannot be empty.');
        }

        const supportedFormats: DocumentFormat[] = [
            'markdown',
            'text',
            'code'
        ];

        if (!supportedFormats.includes(input.document.format)) {
            throw new Error(
                `Unsupported document format: ${input.document.format}`
            );
        }

        if (
            input.printOptions?.copies !== undefined &&
            (
                !Number.isInteger(input.printOptions.copies) ||
                input.printOptions.copies < 1
            )
        ) {
            throw new Error('Copies must be a positive integer.');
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