import { test } from '../baseFixtures';
import { doCachedLogin } from '../login';

test('Quick Count - Page', async ({ browser }) => {
  const page = await doCachedLogin(browser);

  await page.goto('/stock/quick-count/');
  await page.getByRole('heading', { name: 'Quick Count' }).waitFor();
  await page
    .getByText('For initial counts without placards', { exact: false })
    .waitFor();
  await page.getByRole('tab', { name: 'Find' }).click();
  await page
    .getByText(
      'Type to search in-stock bins by part number, MO/SO, or location'
    )
    .waitFor();
  await page.getByRole('tab', { name: 'Move Location' }).click();
  await page
    .getByText(
      'Scan the source location barcode or QR code, then the destination',
      { exact: false }
    )
    .waitFor();
  await page.getByRole('tab', { name: 'Count' }).click();
  await page.getByLabel('quick-count-part-input').waitFor();
  await page.getByLabel('quick-count-main-wedge-input').click();

  await page.getByLabel('navigation-menu').click();
  await page.getByRole('link', { name: 'Quick Count' }).waitFor();
});
