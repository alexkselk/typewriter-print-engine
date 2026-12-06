
#include <windows.h>
#include <winspool.h>
#include <node_api.h>

#include <algorithm>
#include <climits>
#include <cmath>
#include <cstdint>
#include <cwctype>
#include <filesystem>
#include <mutex>
#include <string>
#include <vector>

struct PrintResult
{
    int pagesPrinted = 0;
};

struct PrintOptions
{
    std::wstring printerName;
    int copies = 1;

    bool hasOrientation = false;
    std::wstring orientation;

    bool hasPaperSize = false;
    std::wstring paperSize;

    bool hasColorMode = false;
    std::wstring colorMode;
};

struct PdfiumLibraryConfig
{
    int version;
    const char **userFontPaths;
    void *isolate;
    unsigned int v8EmbedderSlot;
};

using PdfiumInitLibraryWithConfigFn =
    void(WINAPI *)(const PdfiumLibraryConfig *);

using PdfiumLoadDocumentFn =
    void *(WINAPI *)(const char *, const char *);

using PdfiumGetPageCountFn = int(WINAPI *)(void *);
using PdfiumLoadPageFn = void *(WINAPI *)(void *, int);

// FPDF_GetPageWidth / FPDF_GetPageHeight return double.
using PdfiumGetPageDimensionFn = double(WINAPI *)(void *);

using PdfiumClosePageFn = void(WINAPI *)(void *);
using PdfiumCloseDocumentFn = void(WINAPI *)(void *);
using PdfiumGetLastErrorFn = unsigned long(WINAPI *)();

struct PdfiumApi
{
    HMODULE module = nullptr;

    PdfiumInitLibraryWithConfigFn initLibraryWithConfig = nullptr;
    PdfiumLoadDocumentFn loadDocument = nullptr;
    PdfiumGetPageCountFn getPageCount = nullptr;
    PdfiumLoadPageFn loadPage = nullptr;

    PdfiumGetPageDimensionFn getPageWidth = nullptr;
    PdfiumGetPageDimensionFn getPageHeight = nullptr;

    PdfiumClosePageFn closePage = nullptr;
    PdfiumCloseDocumentFn closeDocument = nullptr;
    PdfiumGetLastErrorFn getLastError = nullptr;

    bool initialized = false;
};

static PdfiumApi g_pdfium;
static std::mutex g_pdfiumMutex;

static std::string WideToUtf8(const std::wstring &value)
{
    if (value.empty())
    {
        return {};
    }

    int length = WideCharToMultiByte(
        CP_UTF8,
        0,
        value.data(),
        static_cast<int>(value.size()),
        nullptr,
        0,
        nullptr,
        nullptr);

    if (length <= 0)
    {
        return {};
    }

    std::string result(length, '\0');

    WideCharToMultiByte(
        CP_UTF8,
        0,
        value.data(),
        static_cast<int>(value.size()),
        result.data(),
        length,
        nullptr,
        nullptr);

    return result;
}

static std::wstring GetWindowsError(DWORD errorCode)
{
    wchar_t buffer[512] = {};

    FormatMessageW(
        FORMAT_MESSAGE_FROM_SYSTEM |
            FORMAT_MESSAGE_IGNORE_INSERTS,
        nullptr,
        errorCode,
        MAKELANGID(LANG_NEUTRAL, SUBLANG_DEFAULT),
        buffer,
        512,
        nullptr);

    return buffer;
}

static bool GetDefaultPrinterName(
    std::wstring &printerName,
    DWORD &errorCode)
{
    DWORD size = 0;
    GetDefaultPrinterW(nullptr, &size);

    if (size == 0)
    {
        errorCode = GetLastError();
        return false;
    }

    std::vector<wchar_t> buffer(size);

    if (!GetDefaultPrinterW(buffer.data(), &size))
    {
        errorCode = GetLastError();
        return false;
    }

    printerName = buffer.data();

    if (printerName.empty())
    {
        errorCode = ERROR_PRINTER_NOT_FOUND;
        return false;
    }

    return true;
}

static bool GetStringArgument(
    napi_env env,
    napi_value value,
    std::wstring &result)
{
    napi_valuetype type;

    if (napi_typeof(env, value, &type) != napi_ok ||
        type != napi_string)
    {
        return false;
    }

    size_t length = 0;

    napi_get_value_string_utf16(
        env,
        value,
        nullptr,
        0,
        &length);

    std::vector<char16_t> buffer(length + 1);

    size_t written = 0;

    napi_get_value_string_utf16(
        env,
        value,
        buffer.data(),
        buffer.size(),
        &written);

    result.assign(
        reinterpret_cast<const wchar_t *>(buffer.data()),
        written);

    return true;
}

static bool GetOptionalStringProperty(
    napi_env env,
    napi_value object,
    const char *propertyName,
    std::wstring &result,
    bool &present)
{
    napi_value value;

    if (napi_get_named_property(
            env,
            object,
            propertyName,
            &value) != napi_ok)
    {
        return false;
    }

    napi_valuetype type;

    if (napi_typeof(env, value, &type) != napi_ok)
    {
        return false;
    }

    if (type == napi_undefined)
    {
        present = false;
        return true;
    }

    present = true;
    return GetStringArgument(env, value, result);
}

static bool GetOptionalIntProperty(
    napi_env env,
    napi_value object,
    const char *propertyName,
    int &result,
    bool &present)
{
    napi_value value;

    if (napi_get_named_property(
            env,
            object,
            propertyName,
            &value) != napi_ok)
    {
        return false;
    }

    napi_valuetype type;

    if (napi_typeof(env, value, &type) != napi_ok)
    {
        return false;
    }

    if (type == napi_undefined)
    {
        present = false;
        return true;
    }

    if (type != napi_number)
    {
        return false;
    }

    double number = 0;

    if (napi_get_value_double(env, value, &number) != napi_ok)
    {
        return false;
    }

    if (!std::isfinite(number) ||
        std::floor(number) != number ||
        number < 1 ||
        number > SHRT_MAX)
    {
        return false;
    }

    result = static_cast<int>(number);
    present = true;

    return true;
}

static bool ParsePrintOptions(
    napi_env env,
    napi_value value,
    PrintOptions &options)
{
    napi_valuetype type;

    if (napi_typeof(env, value, &type) != napi_ok)
    {
        return false;
    }

    if (type == napi_undefined)
    {
        return true;
    }

    if (type != napi_object)
    {
        return false;
    }

    bool present = false;

    if (!GetOptionalStringProperty(
            env,
            value,
            "printerName",
            options.printerName,
            present))
    {
        return false;
    }

    if (!GetOptionalIntProperty(
            env,
            value,
            "copies",
            options.copies,
            present))
    {
        return false;
    }

    if (!GetOptionalStringProperty(
            env,
            value,
            "orientation",
            options.orientation,
            options.hasOrientation))
    {
        return false;
    }

    if (!GetOptionalStringProperty(
            env,
            value,
            "paperSize",
            options.paperSize,
            options.hasPaperSize))
    {
        return false;
    }

    if (!GetOptionalStringProperty(
            env,
            value,
            "colorMode",
            options.colorMode,
            options.hasColorMode))
    {
        return false;
    }

    return true;
}

static std::wstring ToUpper(std::wstring value)
{
    for (auto &ch : value)
    {
        ch = static_cast<wchar_t>(towupper(ch));
    }

    return value;
}

static bool GetPaperSizeCode(
    const std::wstring &name,
    short &paperSize)
{
    const std::wstring value = ToUpper(name);

    if (value == L"A3")
        paperSize = DMPAPER_A3;
    else if (value == L"A4")
        paperSize = DMPAPER_A4;
    else if (value == L"A5")
        paperSize = DMPAPER_A5;
    else if (value == L"B4")
        paperSize = DMPAPER_B4;
    else if (value == L"B5")
        paperSize = DMPAPER_B5;
    else if (value == L"LETTER")
        paperSize = DMPAPER_LETTER;
    else if (value == L"LEGAL")
        paperSize = DMPAPER_LEGAL;
    else if (value == L"EXECUTIVE")
        paperSize = DMPAPER_EXECUTIVE;
    else if (value == L"TABLOID")
        paperSize = DMPAPER_TABLOID;
    else
        return false;

    return true;
}

static HDC CreateConfiguredPrinterDC(
    const PrintOptions &options,
    DWORD &errorCode)
{
    std::wstring printerName = options.printerName;

    if (printerName.empty())
    {
        if (!GetDefaultPrinterName(printerName, errorCode))
        {
            return nullptr;
        }
    }

    if (options.copies < 1 || options.copies > SHRT_MAX)
    {
        errorCode = ERROR_INVALID_PARAMETER;
        return nullptr;
    }

    short paperSizeCode = 0;

    if (options.hasPaperSize &&
        !GetPaperSizeCode(options.paperSize, paperSizeCode))
    {
        errorCode = ERROR_INVALID_PARAMETER;
        return nullptr;
    }

    if (options.hasOrientation &&
        options.orientation != L"portrait" &&
        options.orientation != L"landscape")
    {
        errorCode = ERROR_INVALID_PARAMETER;
        return nullptr;
    }

    if (options.hasColorMode &&
        options.colorMode != L"color" &&
        options.colorMode != L"monochrome")
    {
        errorCode = ERROR_INVALID_PARAMETER;
        return nullptr;
    }

    HANDLE printerHandle = nullptr;

    if (!OpenPrinterW(
            printerName.data(),
            &printerHandle,
            nullptr))
    {
        errorCode = GetLastError();
        return nullptr;
    }

    LONG devModeSize = DocumentPropertiesW(
        nullptr,
        printerHandle,
        printerName.data(),
        nullptr,
        nullptr,
        0);

    if (devModeSize <= 0)
    {
        errorCode = GetLastError();
        ClosePrinter(printerHandle);
        return nullptr;
    }

    std::vector<BYTE> defaultBuffer(
        static_cast<size_t>(devModeSize));

    std::vector<BYTE> configuredBuffer(
        static_cast<size_t>(devModeSize));

    auto defaultMode =
        reinterpret_cast<DEVMODEW *>(defaultBuffer.data());

    auto configuredMode =
        reinterpret_cast<DEVMODEW *>(configuredBuffer.data());

    LONG defaultResult = DocumentPropertiesW(
        nullptr,
        printerHandle,
        printerName.data(),
        defaultMode,
        nullptr,
        DM_OUT_BUFFER);

    if (defaultResult != IDOK)
    {
        errorCode = ERROR_INVALID_DATA;
        ClosePrinter(printerHandle);
        return nullptr;
    }

    if (options.copies > 1)
    {
        defaultMode->dmFields |= DM_COPIES;
        defaultMode->dmCopies =
            static_cast<short>(options.copies);
    }

    if (options.hasOrientation)
    {
        defaultMode->dmFields |= DM_ORIENTATION;
        defaultMode->dmOrientation =
            options.orientation == L"landscape"
                ? DMORIENT_LANDSCAPE
                : DMORIENT_PORTRAIT;
    }

    if (options.hasPaperSize)
    {
        defaultMode->dmFields |= DM_PAPERSIZE;
        defaultMode->dmPaperSize = paperSizeCode;
    }

    if (options.hasColorMode)
    {
        defaultMode->dmFields |= DM_COLOR;
        defaultMode->dmColor =
            options.colorMode == L"color"
                ? DMCOLOR_COLOR
                : DMCOLOR_MONOCHROME;
    }

    LONG validationResult = DocumentPropertiesW(
        nullptr,
        printerHandle,
        printerName.data(),
        configuredMode,
        defaultMode,
        DM_IN_BUFFER | DM_OUT_BUFFER);

    if (validationResult != IDOK)
    {
        errorCode = ERROR_INVALID_DATA;
        ClosePrinter(printerHandle);
        return nullptr;
    }

    if (
        (options.copies > 1 &&
         (!(configuredMode->dmFields & DM_COPIES) ||
          configuredMode->dmCopies != options.copies)) ||
        (options.hasOrientation &&
         (!(configuredMode->dmFields & DM_ORIENTATION) ||
          configuredMode->dmOrientation !=
              defaultMode->dmOrientation)) ||
        (options.hasPaperSize &&
         (!(configuredMode->dmFields & DM_PAPERSIZE) ||
          configuredMode->dmPaperSize != paperSizeCode)) ||
        (options.hasColorMode &&
         (!(configuredMode->dmFields & DM_COLOR) ||
          configuredMode->dmColor != defaultMode->dmColor)))
    {
        errorCode = ERROR_NOT_SUPPORTED;
        ClosePrinter(printerHandle);
        return nullptr;
    }

    HDC hdc = CreateDCW(
        L"WINSPOOL",
        printerName.c_str(),
        nullptr,
        configuredMode);

    if (!hdc)
    {
        errorCode = GetLastError();

        if (errorCode == ERROR_SUCCESS)
        {
            errorCode = ERROR_GEN_FAILURE;
        }
    }

    ClosePrinter(printerHandle);

    return hdc;
}

static std::vector<std::wstring> SplitLines(
    const std::wstring &text)
{
    std::vector<std::wstring> lines;
    std::wstring current;

    for (size_t i = 0; i < text.size(); ++i)
    {
        wchar_t ch = text[i];

        if (ch == L'\r' || ch == L'\n')
        {
            if (ch == L'\r' &&
                i + 1 < text.size() &&
                text[i + 1] == L'\n')
            {
                ++i;
            }

            lines.push_back(current);
            current.clear();
        }
        else if (ch == L'\t')
        {
            current += L"    ";
        }
        else
        {
            current += ch;
        }
    }

    lines.push_back(current);

    return lines;
}

static std::vector<std::wstring> WrapLine(
    HDC hdc,
    const std::wstring &line,
    int maxWidth)
{
    if (line.empty())
    {
        return {L""};
    }

    std::vector<std::wstring> result;
    size_t offset = 0;

    while (offset < line.size())
    {
        int remaining =
            static_cast<int>(line.size() - offset);

        int fit = 0;
        SIZE extent = {};

        GetTextExtentExPointW(
            hdc,
            line.c_str() + offset,
            remaining,
            maxWidth,
            &fit,
            nullptr,
            &extent);

        if (fit <= 0)
        {
            fit = 1;
        }

        if (fit < remaining)
        {
            int breakAt = fit;

            while (
                breakAt > 0 &&
                line[offset + breakAt - 1] != L' ' &&
                line[offset + breakAt - 1] != L'\t')
            {
                --breakAt;
            }

            if (breakAt > 0)
            {
                fit = breakAt;
            }
        }

        if (
            offset + fit < line.size() &&
            fit > 0 &&
            line[offset + fit - 1] >= 0xD800 &&
            line[offset + fit - 1] <= 0xDBFF &&
            line[offset + fit] >= 0xDC00 &&
            line[offset + fit] <= 0xDFFF)
        {
            ++fit;
        }

        result.push_back(line.substr(offset, fit));
        offset += fit;

        while (
            offset < line.size() &&
            (line[offset] == L' ' || line[offset] == L'\t'))
        {
            ++offset;
        }
    }

    return result;
}

static bool PrintDocument(
    const std::wstring &text,
    const PrintOptions &options,
    PrintResult &result,
    DWORD &errorCode)
{
    HDC hdc = CreateConfiguredPrinterDC(options, errorCode);

    if (!hdc)
    {
        return false;
    }

    const int dpiX = GetDeviceCaps(hdc, LOGPIXELSX);
    const int dpiY = GetDeviceCaps(hdc, LOGPIXELSY);
    const int printableWidth = GetDeviceCaps(hdc, HORZRES);
    const int printableHeight = GetDeviceCaps(hdc, VERTRES);

    if (dpiX <= 0 || dpiY <= 0 ||
        printableWidth <= 0 || printableHeight <= 0)
    {
        errorCode = GetLastError();
        DeleteDC(hdc);
        return false;
    }

    const int marginX = dpiX / 2;
    const int marginY = dpiY / 2;
    const int left = marginX;
    const int top = marginY;
    const int bottom = printableHeight - marginY;
    const int textWidth = printableWidth - 2 * marginX;

    HFONT font = CreateFontW(
        -MulDiv(10, dpiY, 72),
        0,
        0,
        0,
        FW_NORMAL,
        FALSE,
        FALSE,
        FALSE,
        DEFAULT_CHARSET,
        OUT_DEFAULT_PRECIS,
        CLIP_DEFAULT_PRECIS,
        CLEARTYPE_QUALITY,
        FIXED_PITCH | FF_MODERN,
        L"Consolas");

    if (!font)
    {
        errorCode = GetLastError();
        DeleteDC(hdc);
        return false;
    }

    HGDIOBJ previousFont = SelectObject(hdc, font);
    TEXTMETRICW metrics = {};

    if (!GetTextMetricsW(hdc, &metrics))
    {
        errorCode = GetLastError();
        SelectObject(hdc, previousFont);
        DeleteObject(font);
        DeleteDC(hdc);
        return false;
    }

    const int lineHeight =
        metrics.tmHeight + metrics.tmExternalLeading + 2;

    SetBkMode(hdc, TRANSPARENT);
    SetTextColor(hdc, RGB(0, 0, 0));

    DOCINFOW documentInfo = {};
    documentInfo.cbSize = sizeof(documentInfo);
    documentInfo.lpszDocName = L"TypeWriter Print";

    if (StartDocW(hdc, &documentInfo) <= 0)
    {
        errorCode = GetLastError();
        SelectObject(hdc, previousFont);
        DeleteObject(font);
        DeleteDC(hdc);
        return false;
    }

    bool success = true;
    bool pageStarted = false;
    int y = top;

    auto startPage = [&]() -> bool
    {
        if (StartPage(hdc) <= 0)
        {
            errorCode = GetLastError();
            return false;
        }

        pageStarted = true;
        ++result.pagesPrinted;
        y = top;

        return true;
    };

    auto finishPage = [&]() -> bool
    {
        if (!pageStarted)
        {
            return true;
        }

        if (EndPage(hdc) <= 0)
        {
            errorCode = GetLastError();
            return false;
        }

        pageStarted = false;

        return true;
    };

    if (!startPage())
    {
        success = false;
    }

    const auto logicalLines = SplitLines(text);

    for (const auto &logicalLine : logicalLines)
    {
        if (!success)
        {
            break;
        }

        const auto wrappedLines =
            WrapLine(hdc, logicalLine, textWidth);

        for (const auto &line : wrappedLines)
        {
            if (y + lineHeight > bottom)
            {
                if (!finishPage() || !startPage())
                {
                    success = false;
                    break;
                }
            }

            if (!line.empty() &&
                !TextOutW(
                    hdc,
                    left,
                    y,
                    line.c_str(),
                    static_cast<int>(line.size())))
            {
                errorCode = GetLastError();
                success = false;
                break;
            }

            y += lineHeight;
        }
    }

    if (success && !finishPage())
    {
        success = false;
    }

    if (success && EndDoc(hdc) <= 0)
    {
        errorCode = GetLastError();
        success = false;
    }

    if (!success)
    {
        AbortDoc(hdc);
    }
    else
    {
        result.pagesPrinted *= options.copies;
    }

    SelectObject(hdc, previousFont);
    DeleteObject(font);
    DeleteDC(hdc);

    return success;
}

static bool LoadPdfium(
    const std::wstring &dllPath,
    std::string &error)
{
    if (g_pdfium.initialized)
    {
        return true;
    }

    if (!std::filesystem::path(dllPath).is_absolute())
    {
        error = "PDFium DLL path must be absolute.";
        return false;
    }

    if (!g_pdfium.module)
    {
        g_pdfium.module = LoadLibraryExW(
            dllPath.c_str(),
            nullptr,
            LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR |
                LOAD_LIBRARY_SEARCH_DEFAULT_DIRS);

        if (!g_pdfium.module)
        {
            error =
                "Unable to load pdfium.dll. Windows error: " +
                std::to_string(GetLastError());

            return false;
        }
    }

    auto getFunction = [&](const char *name) -> FARPROC
    {
        FARPROC function =
            GetProcAddress(g_pdfium.module, name);

        if (!function && error.empty())
        {
            error =
                std::string("PDFium export not found: ") + name;
        }

        return function;
    };

    g_pdfium.initLibraryWithConfig =
        reinterpret_cast<PdfiumInitLibraryWithConfigFn>(
            getFunction("FPDF_InitLibraryWithConfig"));

    g_pdfium.loadDocument =
        reinterpret_cast<PdfiumLoadDocumentFn>(
            getFunction("FPDF_LoadDocument"));

    g_pdfium.getPageCount =
        reinterpret_cast<PdfiumGetPageCountFn>(
            getFunction("FPDF_GetPageCount"));

    g_pdfium.loadPage =
        reinterpret_cast<PdfiumLoadPageFn>(
            getFunction("FPDF_LoadPage"));

    g_pdfium.getPageWidth =
        reinterpret_cast<PdfiumGetPageDimensionFn>(
            getFunction("FPDF_GetPageWidth"));

    g_pdfium.getPageHeight =
        reinterpret_cast<PdfiumGetPageDimensionFn>(
            getFunction("FPDF_GetPageHeight"));

    g_pdfium.closePage =
        reinterpret_cast<PdfiumClosePageFn>(
            getFunction("FPDF_ClosePage"));

    g_pdfium.closeDocument =
        reinterpret_cast<PdfiumCloseDocumentFn>(
            getFunction("FPDF_CloseDocument"));

    g_pdfium.getLastError =
        reinterpret_cast<PdfiumGetLastErrorFn>(
            getFunction("FPDF_GetLastError"));

    if (!error.empty())
    {
        return false;
    }

    PdfiumLibraryConfig config = {};
    config.version = 2;

    g_pdfium.initLibraryWithConfig(&config);
    g_pdfium.initialized = true;

    return true;
}

static napi_value InspectPdfCallback(
    napi_env env,
    napi_callback_info info)
{
    size_t argc = 2;
    napi_value argv[2] = {};

    napi_get_cb_info(
        env,
        info,
        &argc,
        argv,
        nullptr,
        nullptr);

    if (argc != 2)
    {
        napi_throw_type_error(
            env,
            nullptr,
            "inspectPdf requires pdfiumDllPath and pdfPath.");

        return nullptr;
    }

    std::wstring dllPath;
    std::wstring pdfPath;

    if (!GetStringArgument(env, argv[0], dllPath) ||
        !GetStringArgument(env, argv[1], pdfPath))
    {
        napi_throw_type_error(
            env,
            nullptr,
            "PDFium DLL path and PDF path must be strings.");

        return nullptr;
    }

    if (!std::filesystem::path(pdfPath).is_absolute())
    {
        napi_throw_type_error(
            env,
            nullptr,
            "PDF path must be absolute.");

        return nullptr;
    }

    const DWORD attributes =
        GetFileAttributesW(pdfPath.c_str());

    if (attributes == INVALID_FILE_ATTRIBUTES ||
        (attributes & FILE_ATTRIBUTE_DIRECTORY))
    {
        napi_throw_error(
            env,
            nullptr,
            "PDF file does not exist or is not a regular file.");

        return nullptr;
    }

    std::lock_guard<std::mutex> lock(g_pdfiumMutex);

    std::string loadError;

    if (!LoadPdfium(dllPath, loadError))
    {
        napi_throw_error(
            env,
            nullptr,
            loadError.c_str());

        return nullptr;
    }

    const std::string utf8PdfPath = WideToUtf8(pdfPath);

    if (utf8PdfPath.empty())
    {
        napi_throw_error(
            env,
            nullptr,
            "Unable to convert PDF path to UTF-8.");

        return nullptr;
    }

    void *document = g_pdfium.loadDocument(
        utf8PdfPath.c_str(),
        nullptr);

    if (!document)
    {
        const unsigned long pdfiumError =
            g_pdfium.getLastError();

        const std::string message =
            "PDFium could not open the document. "
            "PDFium error code: " +
            std::to_string(pdfiumError);

        napi_throw_error(
            env,
            nullptr,
            message.c_str());

        return nullptr;
    }

    const int pageCount =
        g_pdfium.getPageCount(document);

    if (pageCount <= 0)
    {
        g_pdfium.closeDocument(document);

        napi_throw_error(
            env,
            nullptr,
            "PDFium opened the document but found no pages.");

        return nullptr;
    }

    napi_value result;
    napi_create_object(env, &result);

    napi_value countValue;
    napi_create_int32(env, pageCount, &countValue);

    napi_set_named_property(
        env,
        result,
        "pageCount",
        countValue);

    napi_value pages;

    napi_create_array_with_length(
        env,
        static_cast<size_t>(pageCount),
        &pages);

    for (int i = 0; i < pageCount; ++i)
    {
        void *page = g_pdfium.loadPage(document, i);

        if (!page)
        {
            g_pdfium.closeDocument(document);

            napi_throw_error(
                env,
                nullptr,
                "PDFium failed to load a page.");

            return nullptr;
        }

        // These two PDFium functions return double.
        const double width =
            g_pdfium.getPageWidth(page);

        const double height =
            g_pdfium.getPageHeight(page);

        g_pdfium.closePage(page);

        if (!std::isfinite(width) ||
            !std::isfinite(height) ||
            width <= 0.0 ||
            height <= 0.0)
        {
            g_pdfium.closeDocument(document);

            const std::string message =
                "PDFium returned invalid page dimensions. "
                "Page: " +
                std::to_string(i + 1) +
                ", width: " + std::to_string(width) +
                ", height: " + std::to_string(height);

            napi_throw_error(
                env,
                nullptr,
                message.c_str());

            return nullptr;
        }

        napi_value pageInfo;
        napi_create_object(env, &pageInfo);

        napi_value indexValue;
        napi_create_int32(env, i + 1, &indexValue);

        napi_set_named_property(
            env,
            pageInfo,
            "number",
            indexValue);

        napi_value widthNapiValue;
        napi_create_double(
            env,
            width,
            &widthNapiValue);

        napi_set_named_property(
            env,
            pageInfo,
            "width",
            widthNapiValue);

        napi_value heightNapiValue;
        napi_create_double(
            env,
            height,
            &heightNapiValue);

        napi_set_named_property(
            env,
            pageInfo,
            "height",
            heightNapiValue);

        napi_set_element(
            env,
            pages,
            static_cast<uint32_t>(i),
            pageInfo);
    }

    g_pdfium.closeDocument(document);

    napi_set_named_property(
        env,
        result,
        "pages",
        pages);

    napi_value loaded;
    napi_get_boolean(env, true, &loaded);

    napi_set_named_property(
        env,
        result,
        "loaded",
        loaded);

    return result;
}

#include "pdfiumPrint.inc"

static napi_value GetPrinters(
    napi_env env,
    napi_callback_info)
{
    DWORD needed = 0;
    DWORD returned = 0;

    EnumPrintersW(
        PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS,
        nullptr,
        2,
        nullptr,
        0,
        &needed,
        &returned);

    napi_value result;
    napi_create_array(env, &result);

    if (needed == 0)
    {
        return result;
    }

    std::vector<unsigned char> buffer(needed);

    if (!EnumPrintersW(
            PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS,
            nullptr,
            2,
            buffer.data(),
            needed,
            &needed,
            &returned))
    {
        napi_throw_error(
            env,
            nullptr,
            "EnumPrintersW failed");

        return nullptr;
    }

    auto printers =
        reinterpret_cast<PRINTER_INFO_2W *>(buffer.data());

    for (DWORD i = 0; i < returned; ++i)
    {
        napi_value name;

        napi_create_string_utf16(
            env,
            reinterpret_cast<const char16_t *>(
                printers[i].pPrinterName),
            NAPI_AUTO_LENGTH,
            &name);

        napi_set_element(env, result, i, name);
    }

    return result;
}

static napi_value PrintTextCallback(
    napi_env env,
    napi_callback_info info)
{
    size_t argc = 2;
    napi_value argv[2] = {};

    napi_get_cb_info(
        env,
        info,
        &argc,
        argv,
        nullptr,
        nullptr);

    if (argc < 1)
    {
        napi_throw_type_error(
            env,
            nullptr,
            "printText requires a text argument.");

        return nullptr;
    }

    std::wstring text;

    if (!GetStringArgument(env, argv[0], text))
    {
        napi_throw_type_error(
            env,
            nullptr,
            "Document content must be a string.");

        return nullptr;
    }

    PrintOptions options;

    if (argc >= 2 &&
        !ParsePrintOptions(env, argv[1], options))
    {
        napi_throw_type_error(
            env,
            nullptr,
            "Invalid print options.");

        return nullptr;
    }

    PrintResult printResult;
    DWORD errorCode = 0;

    if (!PrintDocument(
            text,
            options,
            printResult,
            errorCode))
    {
        const std::string message =
            "Windows printing failed. Error " +
            std::to_string(errorCode) +
            ": " +
            WideToUtf8(GetWindowsError(errorCode));

        napi_throw_error(
            env,
            nullptr,
            message.c_str());

        return nullptr;
    }

    napi_value result;
    napi_create_object(env, &result);

    napi_value status;

    napi_create_string_utf8(
        env,
        "printed",
        NAPI_AUTO_LENGTH,
        &status);

    napi_set_named_property(
        env,
        result,
        "status",
        status);

    napi_value pages;

    napi_create_int32(
        env,
        printResult.pagesPrinted,
        &pages);

    napi_set_named_property(
        env,
        result,
        "pagesPrinted",
        pages);

    return result;
}

static napi_value Init(
    napi_env env,
    napi_value exports)
{
    napi_value getPrintersFunction;

    napi_create_function(
        env,
        "getPrinters",
        NAPI_AUTO_LENGTH,
        GetPrinters,
        nullptr,
        &getPrintersFunction);

    napi_set_named_property(
        env,
        exports,
        "getPrinters",
        getPrintersFunction);

    napi_value printTextFunction;

    napi_create_function(
        env,
        "printText",
        NAPI_AUTO_LENGTH,
        PrintTextCallback,
        nullptr,
        &printTextFunction);

    napi_set_named_property(
        env,
        exports,
        "printText",
        printTextFunction);

    napi_value inspectPdfFunction;

    napi_create_function(
        env,
        "inspectPdf",
        NAPI_AUTO_LENGTH,
        InspectPdfCallback,
        nullptr,
        &inspectPdfFunction);

    napi_set_named_property(
        env,
        exports,
        "inspectPdf",
        inspectPdfFunction);

    napi_value printPdfFunction;

    napi_create_function(
        env,
        "printPdf",
        NAPI_AUTO_LENGTH,
        PrintPdfCallback,
        nullptr,
        &printPdfFunction);

    napi_set_named_property(
        env,
        exports,
        "printPdf",
        printPdfFunction);

    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
