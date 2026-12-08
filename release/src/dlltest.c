#include <windows.h>
BOOL WINAPI DllMain(HINSTANCE h, DWORD r, LPVOID p){ (void)h;(void)p; if(r==DLL_PROCESS_ATTACH) OutputDebugStringA("hi"); return TRUE; }
