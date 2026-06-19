const fs = require('fs');
const path = require('path');
const dir = path.join(__dirname, '../public');

const files = fs.readdirSync(dir).filter(f => f.endsWith('.html'));
const searchRegex = /<a href="index\.html" class="nav-brand">\s*<span class="brand-mark">FF<\/span>\s*<span>FF Arena<\/span>\s*<\/a>/g;
const replacement = `<a href="index.html" class="nav-brand">\n      <img src="images/logo.png" alt="FF Arena" class="nav-logo">\n    </a>`;

files.forEach(f => {
  const p = path.join(dir, f);
  let content = fs.readFileSync(p, 'utf8');
  if (searchRegex.test(content)) {
    content = content.replace(searchRegex, replacement);
    fs.writeFileSync(p, content);
    console.log(`Updated ${f}`);
  }
});
