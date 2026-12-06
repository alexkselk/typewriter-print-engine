{
  "variables": {
    "enable_thin_lto%": "false",
    "enable_lto%": "false",
    "enable_pgo_use%": "false",
    "enable_pgo_generate%": "false"
  },
  "targets": [
    {
      "target_name": "typewriter_print_native",
      "sources": [
        "native/windows/addon.cpp"
      ],
      "defines": [
        "NAPI_VERSION=8",
        "UNICODE",
        "_UNICODE",
        "WIN32_LEAN_AND_MEAN"
      ],
      "libraries": [
        "winspool.lib",
        "comdlg32.lib",
        "gdi32.lib"
      ],
      "conditions": [
        [
          "OS=='win'",
          {
            "msvs_settings": {
              "VCCLCompilerTool": {
                "ExceptionHandling": 1,
                "AdditionalOptions": [
                  "/std:c++17"
                ]
              }
            }
          }
        ]
      ]
    }
  ]
}