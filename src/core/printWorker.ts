
import { parentPort, workerData } from 'worker_threads';
import { createPrintAdapter } from '../platform';
import { PrintRequest, PrintResult } from '../platform/printAdapter';

interface WorkerRequest {
    request: PrintRequest;
}

interface WorkerResponse {
    success: boolean;
    result?: PrintResult;
    error?: string;
}

function run(): void {
    if (!parentPort) {
        throw new Error('Print worker requires a parent port.');
    }

    try {
        const { request } = workerData as WorkerRequest;
        const adapter = createPrintAdapter();
        const result = adapter.print(request);

        const response: WorkerResponse = {
            success: true,
            result
        };

        parentPort.postMessage(response);
    } catch (error) {
        const response: WorkerResponse = {
            success: false,
            error: error instanceof Error
                ? error.message
                : 'Unknown printing error.'
        };

        parentPort.postMessage(response);
    }
}

run();
