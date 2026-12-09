import { TimeoutError } from "puppeteer-core";

export async function dismissOnboardingTab(browser, extId, timeoutMs = 4000) {
  const url = `chrome-extension://${extId}/guide/guide.html`;
  const isGuide = (t) => t.type() === "page" && t.url() === url;
  const target = browser.targets().find(isGuide) ??
    await browser.waitForTarget(isGuide, { timeout: timeoutMs }).catch((error) => {
      if (error instanceof TimeoutError) return null;
      throw error;
    });

  if (target) {
    const guidePage = await target.page().catch(() => null);
    if (guidePage && (await browser.pages()).length > 1) await guidePage.close();
  }
  const [firstPage] = await browser.pages();
  await firstPage?.bringToFront();
  return Boolean(target);
}
