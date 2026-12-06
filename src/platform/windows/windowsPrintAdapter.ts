
import {
    PrintAdapter,
    PrinterInfo,
    PrintRequest,
    PrintResult
} from '../printAdapter';

import {
    getPrinters,
    printText,
    printPdf
} from './nativePrinter';

export class WindowsPrintAdapter implements PrintAdapter {
    async listPrinters(): Promise<PrinterInfo[]> {
        return getPrinters().map(name => ({ name }));
    }

    async print(request: PrintRequest): Promise<PrintResult> {
        const options = {
            printerName: request.printerName,
            copies: request.copies,
            orientation: request.orientation,
            paperSize: request.paperSize,
            colorMode: request.colorMode
        };

        if (request.format === 'pdf') {
            if (!request.filePath || !request.pdfiumDllPath) {
                throw new Error(
                    'PDF printing requires a PDF path and PDFium runtime.'
                );
            }

            return printPdf(
                request.pdfiumDllPath,
                request.filePath,
                options
            );
        }

        if (typeof request.content !== 'string') {
            throw new Error(
                'Text printing requires document content.'
            );
        }

        return printText(request.content, options);
    }
}
