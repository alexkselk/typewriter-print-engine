export interface PrinterInfo {
    name: string;
}

export interface PrintRequest {
    content: string;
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