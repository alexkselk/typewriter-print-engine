
import {
    PrintAdapter,
    PrinterInfo,
    PrintRequest,
    PrintResult
} from '../printAdapter';

import {
    getPrinters,
    printText
} from './nativePrinter';

export class WindowsPrintAdapter implements PrintAdapter {
    async listPrinters(): Promise<PrinterInfo[]> {
        return getPrinters().map(name => ({ name }));
    }

    async print(request: PrintRequest): Promise<PrintResult> {
        return printText(request.content, {
            printerName: request.printerName,
            copies: request.copies,
            orientation: request.orientation,
            paperSize: request.paperSize,
            colorMode: request.colorMode
        });
    }
}
