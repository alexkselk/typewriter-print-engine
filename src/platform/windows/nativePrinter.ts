
import * as path from 'path';

export interface NativePrintOptions {
    printerName?: string;
    copies?: number;
    orientation?: 'portrait' | 'landscape';
    paperSize?: string;
    colorMode?: 'color' | 'monochrome';
}

export interface NativePrintResult {
    status: 'printed' | 'cancelled';
    pagesPrinted: number;
}

interface NativeAddon {
    getPrinters(): string[];
    printText(
        content: string,
        options?: NativePrintOptions
    ): NativePrintResult;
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
    options?: NativePrintOptions
): NativePrintResult {
    const addon = getNativeAddon();

    if (!options) {
        return addon.printText(content);
    }

    return addon.printText(content, options);
}
