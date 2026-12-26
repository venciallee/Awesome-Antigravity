import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { findChromiumBinary, RawCdpClient } from './cdp.js';

                                
             
                
               
                  
                   
 

                                     
                  
                
              
                 
 

                                  
                     
                    
                                    
                     
                          
 

const PREFLIGHT_FREEZE_SCRIPT = `(() => {
  const audit = [];
  const pages = Array.from(document.querySelectorAll('.agy-print-page'));

  for (const page of pages) {
    const boardId = page.getAttribute('data-board-id') || 'board';

    // 1. Freeze fluid SVG dimensions & viewBox so preferCSSPageSize print reflow cannot collapse SVGs to 0x0
    for (const svg of Array.from(page.querySelectorAll('svg'))) {
      const r = svg.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        if (!svg.getAttribute('viewBox')) {
          svg.setAttribute('viewBox', '0 0 ' + Math.round(r.width) + ' ' + Math.round(r.height));
        }
        svg.setAttribute('width', String(Math.round(r.width)));
        svg.setAttribute('height', String(Math.round(r.height)));
      }
    }

    // 2. Snapshot <canvas> (e.g. WebGL / charts) to crisp PNG <img> so Skia PDF never prints blank canvases
    for (const canvas of Array.from(page.querySelectorAll('canvas'))) {
      try {
        const dataUrl = canvas.toDataURL('image/png');
        const img = document.createElement('img');
        img.src = dataUrl;
        img.style.width = canvas.style.width || (canvas.getBoundingClientRect().width + 'px');
        img.style.height = canvas.style.height || (canvas.getBoundingClientRect().height + 'px');
        img.style.display = getComputedStyle(canvas).display;
        canvas.replaceWith(img);
      } catch {
        audit.push({ boardId, tag: 'canvas', reason: 'tainted-canvas-unprintable' });
      }
    }

    // 3. Audit CSS properties that force Skia PDF rasterization
    for (const el of Array.from(page.querySelectorAll('*'))) {
      const cs = getComputedStyle(el);
      const ueId = el.getAttribute('data-ue-id') || undefined;
      const tag = el.tagName.toLowerCase();
      if (cs.backdropFilter && cs.backdropFilter !== 'none') {
        audit.push({ boardId, ueId, tag, reason: 'backdrop-filter forces layer rasterization' });
      }
      if (cs.filter && cs.filter !== 'none') {
        audit.push({ boardId, ueId, tag, reason: 'css-filter forces layer rasterization' });
      }
      if (cs.mixBlendMode && cs.mixBlendMode !== 'normal') {
        audit.push({ boardId, ueId, tag, reason: 'mix-blend-mode forces layer rasterization' });
      }
      if (cs.maskImage && cs.maskImage !== 'none') {
        audit.push({ boardId, ueId, tag, reason: 'mask-image forces layer rasterization' });
      }
    }
  }

  return audit;
})()`;

function extractBodyContent(html        )                                   {
  const styles           = [];
  const styleRegex = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  let m                        ;
  while ((m = styleRegex.exec(html)) !== null) {
    if (m[1]) styles.push(m[1]);
  }
  const bodyMatch = /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html);
  const body = bodyMatch?.[1] ?? html.replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '');
  return { styles: styles.join('\n'), body };
}

export function buildPrintHarnessHtml(
  boards                          ,
  sharedTokensCss = '',
)         {
  const first = boards[0];
  const pageW = first?.widthPx ?? 1280;
  const pageH = first?.heightPx ?? 720;

  const pageSections = boards
    .map((b, idx) => {
      const { styles, body } = extractBodyContent(b.html);
      const scopeClass = `agy-page-scope-${idx}`;
      return (
        `<section class="agy-print-page ${scopeClass}" data-board-id="${b.id}" ` +
        `style="width:${b.widthPx}px;height:${b.heightPx}px;">` +
        (styles ? `<style>${styles}</style>` : '') +
        `${body}</section>`
      );
    })
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<title>Antigravity Design Print Export</title>
<style>
@page {
  size: ${pageW}px ${pageH}px;
  margin: 0;
}
*, *::before, *::after {
  box-sizing: border-box;
  -webkit-print-color-adjust: exact !important;
  print-color-adjust: exact !important;
}
html, body {
  margin: 0;
  padding: 0;
  background: #ffffff;
}
${sharedTokensCss}
.agy-print-page {
  position: relative;
  overflow: hidden;
  page-break-after: always;
  break-after: page;
  page-break-inside: avoid;
  break-inside: avoid;
}
.agy-print-page:last-child {
  page-break-after: auto;
  break-after: auto;
}
</style>
</head>
<body>
${pageSections}
</body>
</html>`;
}

/**
 * Deterministic Print-Ready Vector PDF compilation via headless Chromium CDP Page.printToPDF.
 * Gracefully degrades to a print-ready @page HTML file if Chromium is absent.
 */
export async function exportPrintVectorPdf(
  boards                          ,
  outputPath        ,
  sharedTokensCss = '',
)                           {
  if (boards.length === 0) {
    throw new Error('Cannot export PDF with zero boards');
  }

  mkdirSync(dirname(outputPath), { recursive: true });
  const harnessHtml = buildPrintHarnessHtml(boards, sharedTokensCss);
  const warnings           = [
    'Color space note: Chromium Skia PDF outputs sRGB. Convert via Ghostscript if CMYK offset printing is required.',
  ];

  const chromePath = findChromiumBinary();
  if (!chromePath) {
    const fallbackPath = outputPath.endsWith('.pdf')
      ? outputPath.replace(/\.pdf$/i, '.print.html')
      : `${outputPath}.print.html`;
    writeFileSync(fallbackPath, harnessHtml, 'utf8');
    warnings.push(
      `Chromium binary not found: wrote print-ready @page HTML to ${fallbackPath}. Open in a browser and Print -> Save as PDF, or install Chrome/Chromium.`,
    );
    return {
      outputPath: fallbackPath,
      pageCount: boards.length,
      vectorAudit: [],
      warnings,
      degradedToHtml: true,
    };
  }

  const first = boards[0] ;
  const cdp = new RawCdpClient({
    chromePath,
    width: first.widthPx,
    height: first.heightPx,
    deviceScaleFactor: 1,
  });

  try {
    await cdp.launch();
    await cdp.setContent(harnessHtml);
    const vectorAudit = (await cdp.evaluate                      (PREFLIGHT_FREEZE_SCRIPT)) ?? [];
    const pdfBuf = await cdp.printToPdf({
      printBackground: true,
      preferCSSPageSize: true,
      marginTop: 0,
      marginBottom: 0,
      marginLeft: 0,
      marginRight: 0,
      scale: 1,
      displayHeaderFooter: false,
      generateTaggedPDF: true,
      generateDocumentOutline: true,
    });
    writeFileSync(outputPath, pdfBuf);
    if (vectorAudit.length > 0) {
      warnings.push(
        `Vector audit detected ${vectorAudit.length} element(s) with CSS filters/blend/backdrop effects that Skia PDF rasterizes.`,
      );
    }
    return {
      outputPath,
      pageCount: boards.length,
      vectorAudit,
      warnings,
      degradedToHtml: false,
    };
  } finally {
    await cdp.close();
  }
}
