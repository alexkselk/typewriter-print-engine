
export interface PrinterInfo {
    name: string;
}

export interface PrintRequest {
    format: 'text' | 'pdf';

    content?: string;
    filePath?: string;
    pdfiumDllPath?: string;

    printerName?: string;
    copies?: number;
    orientation?: 'portrait' | 'landscape';
    paperSize?: string;
    colorMode?: 'color' | 'monochrome';
}

export interface PrintResult {
    status: 'printed' | 'cancelled';
    pagesPrinted: number;
}

export interface PrintAdapter {
    listPrinters(): Promise<PrinterInfo[]>;
    print(request: PrintRequest): Promise<PrintResult>;
}
