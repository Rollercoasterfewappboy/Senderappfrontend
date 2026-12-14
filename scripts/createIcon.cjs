const fs = require('fs');
const path = require('path');
const svg2img = require('svg2img');
const pngToIcoModule = require('png-to-ico');
const pngToIco = pngToIcoModule.default || pngToIcoModule;

const sourceSvgPath = path.join(__dirname, '..', 'public', 'logo.svg');
const sourcePngPath = path.join(__dirname, '..', 'build', 'icon.png');
const iconIcoPath = path.join(__dirname, '..', 'build', 'icon.ico');

if (!fs.existsSync(sourceSvgPath)) {
  console.error(`Source SVG not found: ${sourceSvgPath}`);
  process.exit(1);
}

fs.mkdirSync(path.dirname(sourcePngPath), { recursive: true });

function writePngFromSvg(svgPath, pngPath) {
  return new Promise((resolve, reject) => {
    const svgContent = fs.readFileSync(svgPath, 'utf8');
    svg2img(svgContent, { width: 512, height: 512, format: 'png' }, (error, buffer) => {
      if (error) return reject(error);
      fs.writeFileSync(pngPath, buffer);
      resolve(buffer);
    });
  });
}

(async () => {
  try {
    console.log(`Generating PNG from SVG source: ${sourceSvgPath}`);
    const pngBuffer = await writePngFromSvg(sourceSvgPath, sourcePngPath);

    console.log(`Generating ICO from PNG: ${sourcePngPath}`);
    const icoBuffer = await pngToIco(pngBuffer);
    fs.writeFileSync(iconIcoPath, icoBuffer);

    console.log(`✓ Created ${sourcePngPath}`);
    console.log(`✓ Created ${iconIcoPath}`);
    console.log('✓ Icon files are ready for packaging.');
  } catch (error) {
    console.error('Failed to create icon assets:', error);
    process.exit(1);
  }
})();
