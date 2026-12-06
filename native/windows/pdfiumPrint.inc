
using PdfiumBitmapCreateExFn =
    void* (WINAPI*)(int, int, int, void*, int);

using PdfiumBitmapDestroyFn =
    void (WINAPI*)(void*);

using PdfiumRenderPageBitmapFn =
    void (WINAPI*)(void*, void*, int, int, int, int, int, int);

static napi_value PrintPdfCallback(
    napi_env env,
    napi_callback_info info
) {
    size_t argc = 3;
    napi_value argv[3] = {};

    napi_get_cb_info(
        env, info, &argc, argv, nullptr, nullptr
    );

    if (argc < 2) {
        napi_throw_type_error(
            env, nullptr,
            "printPdf requires pdfiumDllPath and pdfPath."
        );
        return nullptr;
    }

    std::wstring dllPath;
    std::wstring pdfPath;

    if (!GetStringArgument(env, argv[0], dllPath) ||
        !GetStringArgument(env, argv[1], pdfPath)) {
        napi_throw_type_error(
            env, nullptr,
            "PDFium DLL path and PDF path must be strings."
        );
        return nullptr;
    }

    if (!std::filesystem::path(dllPath).is_absolute() ||
        !std::filesystem::path(pdfPath).is_absolute()) {
        napi_throw_type_error(
            env, nullptr,
            "PDFium DLL path and PDF path must be absolute."
        );
        return nullptr;
    }

    const DWORD attributes = GetFileAttributesW(pdfPath.c_str());

    if (attributes == INVALID_FILE_ATTRIBUTES ||
        (attributes & FILE_ATTRIBUTE_DIRECTORY)) {
        napi_throw_error(
            env, nullptr,
            "PDF file does not exist or is not a regular file."
        );
        return nullptr;
    }

    PrintOptions options;

    if (argc >= 3 &&
        !ParsePrintOptions(env, argv[2], options)) {
        napi_throw_type_error(
            env, nullptr,
            "Invalid PDF print options."
        );
        return nullptr;
    }

    std::lock_guard<std::mutex> lock(g_pdfiumMutex);

    std::string loadError;

    if (!LoadPdfium(dllPath, loadError)) {
        napi_throw_error(env, nullptr, loadError.c_str());
        return nullptr;
    }

    auto bitmapCreate = reinterpret_cast<PdfiumBitmapCreateExFn>(
        GetProcAddress(g_pdfium.module, "FPDFBitmap_CreateEx")
    );

    auto bitmapDestroy = reinterpret_cast<PdfiumBitmapDestroyFn>(
        GetProcAddress(g_pdfium.module, "FPDFBitmap_Destroy")
    );

    auto renderPage = reinterpret_cast<PdfiumRenderPageBitmapFn>(
        GetProcAddress(g_pdfium.module, "FPDF_RenderPageBitmap")
    );

    if (!bitmapCreate || !bitmapDestroy || !renderPage) {
        napi_throw_error(
            env, nullptr,
            "Required PDFium bitmap rendering functions are unavailable."
        );
        return nullptr;
    }

    const std::string utf8PdfPath = WideToUtf8(pdfPath);

    if (utf8PdfPath.empty()) {
        napi_throw_error(
            env, nullptr,
            "Unable to convert PDF path to UTF-8."
        );
        return nullptr;
    }

    void* document = g_pdfium.loadDocument(
        utf8PdfPath.c_str(), nullptr
    );

    if (!document) {
        const std::string message =
            "PDFium could not open the document. Error code: " +
            std::to_string(g_pdfium.getLastError());

        napi_throw_error(env, nullptr, message.c_str());
        return nullptr;
    }

    const int pageCount = g_pdfium.getPageCount(document);

    if (pageCount <= 0) {
        g_pdfium.closeDocument(document);

        napi_throw_error(
            env, nullptr,
            "PDFium document contains no pages."
        );
        return nullptr;
    }

    DWORD errorCode = 0;
    HDC hdc = CreateConfiguredPrinterDC(options, errorCode);

    if (!hdc) {
        g_pdfium.closeDocument(document);

        const std::string message =
            "Unable to create printer context. Windows error: " +
            std::to_string(errorCode) + ": " +
            WideToUtf8(GetWindowsError(errorCode));

        napi_throw_error(env, nullptr, message.c_str());
        return nullptr;
    }

    const int dpiX = GetDeviceCaps(hdc, LOGPIXELSX);
    const int dpiY = GetDeviceCaps(hdc, LOGPIXELSY);
    const int printableWidth = GetDeviceCaps(hdc, HORZRES);
    const int printableHeight = GetDeviceCaps(hdc, VERTRES);

    if (dpiX <= 0 || dpiY <= 0 ||
        printableWidth <= 0 || printableHeight <= 0) {
        DeleteDC(hdc);
        g_pdfium.closeDocument(document);

        napi_throw_error(
            env, nullptr,
            "Unable to determine printer dimensions."
        );
        return nullptr;
    }

    DOCINFOW documentInfo = {};
    documentInfo.cbSize = sizeof(documentInfo);
    documentInfo.lpszDocName = L"TypeWriter Print PDF";

    if (StartDocW(hdc, &documentInfo) <= 0) {
        errorCode = GetLastError();
        DeleteDC(hdc);
        g_pdfium.closeDocument(document);

        const std::string message =
            "StartDoc failed. Windows error: " +
            std::to_string(errorCode);

        napi_throw_error(env, nullptr, message.c_str());
        return nullptr;
    }

    bool success = true;
    std::string failureMessage;
    int printedPages = 0;

    constexpr size_t MAX_BITMAP_PIXELS = 40000000;
    constexpr int PDFIUM_BITMAP_BGRx = 3;
    constexpr int PDFIUM_RENDER_ANNOTATIONS = 0x01;

    for (int pageIndex = 0;
         pageIndex < pageCount && success;
         ++pageIndex) {

        void* page = g_pdfium.loadPage(document, pageIndex);

        if (!page) {
            failureMessage =
                "PDFium failed to load page " +
                std::to_string(pageIndex + 1) + ".";
            success = false;
            break;
        }

        const double pageWidthPoints =
            g_pdfium.getPageWidth(page);

        const double pageHeightPoints =
            g_pdfium.getPageHeight(page);

        if (!std::isfinite(pageWidthPoints) ||
            !std::isfinite(pageHeightPoints) ||
            pageWidthPoints <= 0 ||
            pageHeightPoints <= 0) {
            g_pdfium.closePage(page);
            failureMessage =
                "PDFium returned invalid page dimensions.";
            success = false;
            break;
        }

        const double naturalWidth =
            pageWidthPoints * dpiX / 72.0;

        const double naturalHeight =
            pageHeightPoints * dpiY / 72.0;

        const double fitScale = std::min(
            static_cast<double>(printableWidth) / naturalWidth,
            static_cast<double>(printableHeight) / naturalHeight
        );

        double renderScale = fitScale;

        const double estimatedPixels =
            naturalWidth * renderScale *
            naturalHeight * renderScale;

        if (estimatedPixels > MAX_BITMAP_PIXELS) {
            renderScale *= std::sqrt(
                static_cast<double>(MAX_BITMAP_PIXELS) /
                estimatedPixels
            );
        }

        const int bitmapWidth = std::max(
            1,
            static_cast<int>(std::floor(
                naturalWidth * renderScale
            ))
        );

        const int bitmapHeight = std::max(
            1,
            static_cast<int>(std::floor(
                naturalHeight * renderScale
            ))
        );

        const size_t stride =
            static_cast<size_t>(bitmapWidth) * 4;

        const size_t bufferSize =
            stride * static_cast<size_t>(bitmapHeight);

        std::vector<unsigned char> pixels;

        try {
            // Initialize the BGRx bitmap with an opaque white background.
            pixels.assign(bufferSize, 0xFF);
        } catch (...) {
            g_pdfium.closePage(page);
            failureMessage =
                "Unable to allocate memory for PDF page rendering.";
            success = false;
            break;
        }

        void* bitmap = bitmapCreate(
            bitmapWidth,
            bitmapHeight,
            PDFIUM_BITMAP_BGRx,
            pixels.data(),
            static_cast<int>(stride)
        );

        if (!bitmap) {
            g_pdfium.closePage(page);
            failureMessage =
                "PDFium failed to create a page bitmap.";
            success = false;
            break;
        }

        renderPage(
            bitmap,
            page,
            0,
            0,
            bitmapWidth,
            bitmapHeight,
            0,
            PDFIUM_RENDER_ANNOTATIONS
        );

        bitmapDestroy(bitmap);
        g_pdfium.closePage(page);

        if (options.hasColorMode &&
            options.colorMode == L"monochrome") {
            for (size_t i = 0; i < bufferSize; i += 4) {
                const unsigned int blue = pixels[i];
                const unsigned int green = pixels[i + 1];
                const unsigned int red = pixels[i + 2];

                const unsigned char gray =
                    static_cast<unsigned char>(
                        (red * 299 + green * 587 + blue * 114)
                        / 1000
                    );

                pixels[i] = gray;
                pixels[i + 1] = gray;
                pixels[i + 2] = gray;
                pixels[i + 3] = 0xFF;
            }
        }

        if (StartPage(hdc) <= 0) {
            errorCode = GetLastError();
            failureMessage =
                "StartPage failed. Windows error: " +
                std::to_string(errorCode);
            success = false;
            break;
        }

        BITMAPINFO bitmapInfo = {};
        bitmapInfo.bmiHeader.biSize =
            sizeof(BITMAPINFOHEADER);
        bitmapInfo.bmiHeader.biWidth = bitmapWidth;
        bitmapInfo.bmiHeader.biHeight = -bitmapHeight;
        bitmapInfo.bmiHeader.biPlanes = 1;
        bitmapInfo.bmiHeader.biBitCount = 32;
        bitmapInfo.bmiHeader.biCompression = BI_RGB;

        const int destinationX =
            (printableWidth - bitmapWidth) / 2;

        const int destinationY =
            (printableHeight - bitmapHeight) / 2;

        const int copiedLines = StretchDIBits(
            hdc,
            destinationX,
            destinationY,
            bitmapWidth,
            bitmapHeight,
            0,
            0,
            bitmapWidth,
            bitmapHeight,
            pixels.data(),
            &bitmapInfo,
            DIB_RGB_COLORS,
            SRCCOPY
        );

        if (copiedLines == GDI_ERROR || copiedLines == 0) {
            errorCode = GetLastError();
            EndPage(hdc);

            failureMessage =
                "StretchDIBits failed. Windows error: " +
                std::to_string(errorCode);

            success = false;
            break;
        }

        if (EndPage(hdc) <= 0) {
            errorCode = GetLastError();

            failureMessage =
                "EndPage failed. Windows error: " +
                std::to_string(errorCode);

            success = false;
            break;
        }

        ++printedPages;
    }

    if (success) {
        if (EndDoc(hdc) <= 0) {
            errorCode = GetLastError();
            failureMessage =
                "EndDoc failed. Windows error: " +
                std::to_string(errorCode);
            success = false;
        }
    }

    if (!success) {
        AbortDoc(hdc);
    }

    DeleteDC(hdc);
    g_pdfium.closeDocument(document);

    if (!success) {
        napi_throw_error(
            env, nullptr,
            failureMessage.empty()
                ? "PDF printing failed."
                : failureMessage.c_str()
        );
        return nullptr;
    }

    napi_value result;
    napi_create_object(env, &result);

    napi_value status;
    napi_create_string_utf8(
        env, "printed", NAPI_AUTO_LENGTH, &status
    );
    napi_set_named_property(env, result, "status", status);

    napi_value pages;
    napi_create_int32(
        env,
        printedPages * options.copies,
        &pages
    );
    napi_set_named_property(
        env, result, "pagesPrinted", pages
    );

    return result;
}
