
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
    listPrinters(): PrinterInfo[] {
        return getPrinters().map(name => ({ name }));
    }

    print(request: PrintRequest): PrintResult {
        return printText(request.content, {
            printerName: request.printerName,
            copies: request.copies,
            orientation: request.orientation,
            paperSize: request.paperSize,
            colorMode: request.colorMode
        });
    }
}
