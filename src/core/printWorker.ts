
import { parentPort, workerData } from 'worker_threads';
import { createPrintAdapter } from '../platform';

import {
    PrintRequest,
    PrintResult,
    PrinterInfo
} from '../platform/printAdapter';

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

async function run(): Promise<void> {
    const port = parentPort;

    if (!port) {
        throw new Error(
            'Print worker requires a parent port.'
        );
    }

    try {
        const request = workerData as WorkerRequest;
        const adapter = createPrintAdapter();

        let response: WorkerResponse;

        if (request.operation === 'listPrinters') {
            response = {
                success: true,
                printers: await adapter.listPrinters()
            };
        } else {
            response = {
                success: true,
                result: await adapter.print(request.request)
            };
        }

        port.postMessage(response);
    } catch (error) {
        const response: WorkerResponse = {
            success: false,
            error: error instanceof Error
                ? error.message
                : 'Unknown printing error.'
        };

        port.postMessage(response);
    }
}

void run();
