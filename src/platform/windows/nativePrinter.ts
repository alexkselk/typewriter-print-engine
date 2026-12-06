
import * as path from 'path';

export interface NativePrintResult {
    status: 'printed' | 'cancelled';
    pagesPrinted: number;
}

interface NativeAddon {
    getPrinters(): string[];
    printText(content: string, printerName?: string): NativePrintResult;
}

let nativeAddon: NativeAddon | undefined;

function getNativeAddon(): NativeAddon {
    if (!nativeAddon) {
        const addonPath = path.resolve(
            __dirname,
            '../../../build/Release/typewriter_print_native.node'
        );

        nativeAddon = require(addonPath) as NativeAddon;
    }

    return nativeAddon;
}

export function getPrinters(): string[] {
    return getNativeAddon().getPrinters();
}

export function printText(
    content: string,
    printerName?: string
): NativePrintResult {
    const addon = getNativeAddon();

    if (printerName && printerName.trim().length > 0) {
        return addon.printText(content, printerName);
    }

    return addon.printText(content)
