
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
        return printText(request.content, request.printerName);
    }
}
