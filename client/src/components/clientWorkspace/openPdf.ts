/** Open a base64 PDF in a new tab. The tab is opened first (inside the click) so browsers don't block it. */
export async function openPdfInNewTab(load: () => Promise<{ base64: string; fileName: string }>): Promise<void> {
  const win = window.open("", "_blank");
  try {
    const { base64, fileName } = await load();
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    if (win) {
      win.document.title = fileName;
      win.location.href = url;
    } else {
      const a = document.createElement("a");
      a.href = url;
      a.download = fileName;
      a.click();
    }
    setTimeout(() => URL.revokeObjectURL(url), 5 * 60 * 1000);
  } catch (e) {
    win?.close();
    throw e;
  }
}
