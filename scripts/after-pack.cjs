const { execFileSync } = require('node:child_process');
const path = require('node:path');

module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  // Finder metadata can be inherited from a Desktop/iCloud checkout. Only clean
  // the generated application, before signing; never touch source photo folders.
  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('/usr/bin/xattr', ['-cr', appPath]);
};
