
#include <windows.h>
#include <winspool.h>
#include <node_api.h>

#include <vector>

static napi_value GetPrinters(napi_env env, napi_callback_info) {
    DWORD needed = 0;
    DWORD returned = 0;

    EnumPrintersW(
        PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS,
        nullptr,
        2,
        nullptr,
        0,
        &needed,
        &returned
    );

    napi_value result;
    napi_create_array(env, &result);

    if (needed == 0) {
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
        &returned
    )) {
        napi_throw_error(env, nullptr, "EnumPrintersW failed");
        return nullptr;
    }

    auto printers =
        reinterpret_cast<PRINTER_INFO_2W*>(buffer.data());

    for (DWORD i = 0; i < returned; ++i) {
        napi_value name;

        napi_create_string_utf16(
            env,
            reinterpret_cast<const char16_t*>(
                printers[i].pPrinterName
            ),
            NAPI_AUTO_LENGTH,
            &name
        );

        napi_set_element(env, result, i, name);
    }

    return result;
}

static napi_value Init(napi_env env, napi_value exports) {
    napi_value function;

    napi_create_function(
        env,
        "getPrinters",
        NAPI_AUTO_LENGTH,
        GetPrinters,
        nullptr,
        &function
    );

    napi_set_named_property(
        env,
        exports,
        "getPrinters",
        function
    );

    return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, Init)
