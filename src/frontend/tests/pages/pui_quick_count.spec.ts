import { test } from '../baseFixtures';
import { doCachedLogin } from '../login';

test('Quick Count - Page', async ({ browser }) => {
  const page = await doCachedLogin(browser);

  await page.goto('/stock/quick-count/');
  await page.getByRole('heading', { name: 'Quick Count' }).waitFor();
  await page.getByText('Scan parts and placards').waitFor();
  await page.getByLabel('barcode-input-scanner').click();
  await page.getByLabel('quick-count-location-scan-input').waitFor();

  await page.getByLabel('navigation-menu').click();
  await page.getByRole('link', { name: 'Quick Count' }).waitFor();
});
