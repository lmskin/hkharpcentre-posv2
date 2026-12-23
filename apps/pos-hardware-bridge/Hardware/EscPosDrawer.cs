using System.Runtime.InteropServices;
using System.Text;

namespace Hkharp.PosHardwareBridge.Hardware;

/// <summary>
/// Builds raw ESC/POS receipt buffers and RJ11 cash drawer kick sequences (ESC p 0 25 250)
/// and optionally dispatches them to a local Windows printer queue via winspool.Drv.
/// </summary>
public static class EscPosDrawer
{
    public static byte[] BuildDrawerKickCommand(byte pin = 0)
    {
        // Standard ESC p m t1 t2 (Pin 2 / Pin 5 pulse)
        return [0x1B, 0x70, pin, 0x19, 0xFA];
    }

    public static byte[] BuildReceiptPayload(IEnumerable<string> lines, bool openDrawer, byte drawerPin = 0)
    {
        using var ms = new MemoryStream();
        // Initialize ESC/POS printer (ESC @)
        ms.Write([0x1B, 0x40]);

        foreach (var line in lines)
        {
            var bytes = Encoding.UTF8.GetBytes(line + "\n");
            ms.Write(bytes);
        }

        // Feed & partial cut (GS V 66 3)
        ms.Write([0x1D, 0x56, 0x42, 0x03]);

        if (openDrawer)
        {
            ms.Write(BuildDrawerKickCommand(drawerPin));
        }

        return ms.ToArray();
    }

    public static bool TrySendRawBytesToWindowsPrinter(
        string? printerQueueName,
        string documentTitle,
        byte[] payload,
        out string? error)
    {
        error = null;
        if (!OperatingSystem.IsWindows() ||
            string.IsNullOrWhiteSpace(printerQueueName) ||
            string.Equals(printerQueueName.Trim(), "(default)", StringComparison.OrdinalIgnoreCase))
        {
            return false;
        }

        var queue = printerQueueName.Trim();
        if (!OpenPrinter(queue, out var hPrinter, IntPtr.Zero))
        {
            error = $"OpenPrinter('{queue}') failed with Win32 error {Marshal.GetLastWin32Error()}";
            return false;
        }

        try
        {
            var docInfo = new DOC_INFO_1
            {
                pDocName = documentTitle,
                pOutputFile = null,
                pDataType = "RAW",
            };

            if (!StartDocPrinter(hPrinter, 1, docInfo))
            {
                error = $"StartDocPrinter('{queue}') failed with Win32 error {Marshal.GetLastWin32Error()}";
                return false;
            }

            try
            {
                if (!StartPagePrinter(hPrinter))
                {
                    error = $"StartPagePrinter('{queue}') failed with Win32 error {Marshal.GetLastWin32Error()}";
                    return false;
                }

                try
                {
                    var unmanagedBytes = Marshal.AllocCoTaskMem(payload.Length);
                    try
                    {
                        Marshal.Copy(payload, 0, unmanagedBytes, payload.Length);
                        if (!WritePrinter(hPrinter, unmanagedBytes, payload.Length, out var written) || written != payload.Length)
                        {
                            error = $"WritePrinter('{queue}') failed with Win32 error {Marshal.GetLastWin32Error()}";
                            return false;
                        }
                        return true;
                    }
                    finally
                    {
                        Marshal.FreeCoTaskMem(unmanagedBytes);
                    }
                }
                finally
                {
                    EndPagePrinter(hPrinter);
                }
            }
            finally
            {
                EndDocPrinter(hPrinter);
            }
        }
        finally
        {
            ClosePrinter(hPrinter);
        }
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private sealed class DOC_INFO_1
    {
        public string? pDocName;
        public string? pOutputFile;
        public string? pDataType;
    }

    [DllImport("winspool.Drv", EntryPoint = "OpenPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool OpenPrinter(string szPrinter, out IntPtr hPrinter, IntPtr pd);

    [DllImport("winspool.Drv", EntryPoint = "ClosePrinter", SetLastError = true)]
    private static extern bool ClosePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartDocPrinterW", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool StartDocPrinter(IntPtr hPrinter, int level, [In] DOC_INFO_1 di);

    [DllImport("winspool.Drv", EntryPoint = "EndDocPrinter", SetLastError = true)]
    private static extern bool EndDocPrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "StartPagePrinter", SetLastError = true)]
    private static extern bool StartPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "EndPagePrinter", SetLastError = true)]
    private static extern bool EndPagePrinter(IntPtr hPrinter);

    [DllImport("winspool.Drv", EntryPoint = "WritePrinter", SetLastError = true)]
    private static extern bool WritePrinter(IntPtr hPrinter, IntPtr pBytes, int dwCount, out int dwWritten);
}
