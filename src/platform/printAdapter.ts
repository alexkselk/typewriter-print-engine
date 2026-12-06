
export interface PrinterInfo {
    name: string;
}

export interface PrintRequest {
    content: string;
    printerName?: string;
}

export interface PrintResult {
    status: 'printed' | 'cancelled';
    pagesPrinted: number;
}

export interface PrintAdapter {
    listPrinters(): PrinterInfo[];
    print(request: PrintRequest): PrintResult;
}
