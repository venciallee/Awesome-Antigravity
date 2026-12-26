import { createZipBuffer } from './zip.js';
                                              
                                             

// Exact 16:9 widescreen slide geometry in ECMA-376 OpenXML
// 1280 * 9525 = 12,192,000 EMU (13.333333 in), 720 * 9525 = 6,858,000 EMU (7.5 in)
export const EMU_PER_CSS_PX = 9525;
export const SLIDE_WIDTH_EMU = 12192000;
export const SLIDE_HEIGHT_EMU = 6858000;
export const CANONICAL_SLIDE_WIDTH_PX = 1280;
export const CANONICAL_SLIDE_HEIGHT_PX = 720;

// 1x1 transparent PNG fallback used when Chromium PNG rasterization is unavailable for asvg:svgBlip
const TRANSPARENT_1X1_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

const METRIC_FONT_MAP                         = {
  inter: 'Aptos',
  'sf pro': 'Helvetica Neue',
  'sf pro display': 'Helvetica Neue',
  'sf pro text': 'Helvetica Neue',
  'system-ui': 'Aptos',
  '-apple-system': 'Helvetica Neue',
  'segoe ui': 'Segoe UI',
  roboto: 'Calibri',
  'dm sans': 'Calibri',
  'plus jakarta sans': 'Aptos',
  'ibm plex sans': 'Calibri',
  'jetbrains mono': 'Consolas',
  'fira code': 'Consolas',
  'sf mono': 'Menlo',
  'noto sans sc': 'PingFang SC',
  'source han sans': 'PingFang SC',
  georgia: 'Georgia',
  'playfair display': 'Georgia',
  'newsreader': 'Georgia',
};

                         
            
            
            
            
 

                            
                                         
                        
 

                                   
                   
                                                     
 

                           
             
             
               
                   
 

                            
               
                     
                     
                
                  
                     
                  
                   
                        
                           
                
 

                                  
                                    
                        
                          
                    
 

                              
              
              
                  
                  
                   
                   
                   
                          
                         
                             
                                
 

                         
     
                    
                    
                   
                           
                       
                                  
                              
                             
                              
                        
     
     
                   
                    
                   
                           
                                 
                            
                                    
     
     
                    
                    
                   
                            
                             
                           
     
     
                  
                    
                   
                        
                                 
                           
     
     
                    
                    
                   
                           
                                       
                         
                                                               
      

                                
             
                
                  
                   
                         
                 
                       
                      
 

                                       
             
                
                    
                 
 

export function escapeXml(raw        )         {
  return raw
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

export function pxToEmu(px        , scaleEmuPerPx = EMU_PER_CSS_PX)         {
  return Math.round(px * scaleEmuPerPx);
}

export function cssFontPxToHundredthsPt(fontSizePx        , fontScale = 1)         {
  return Math.max(100, Math.round(fontSizePx * 0.75 * fontScale * 100));
}

export function cssAngleToOoxmlGradAngle(cssDeg        )         {
  const normalized = ((cssDeg - 90) % 360 + 360) % 360;
  return Math.round(normalized * 60000);
}

export function cssBorderRadiusToAdj(radiusPx        , widthPx        , heightPx        )         {
  const shortSide = Math.max(1, Math.min(widthPx, heightPx));
  return Math.max(0, Math.min(50000, Math.round((radiusPx / shortSide) * 100000)));
}

export function cssBoxShadowToOuterShdw(shadow          , emuPerPx = EMU_PER_CSS_PX)   
                  
               
              
  {
  const blurRad = Math.max(0, Math.round(shadow.blur * emuPerPx));
  const dist = Math.max(0, Math.round(Math.hypot(shadow.dx, shadow.dy) * emuPerPx));
  const deg = ((Math.atan2(shadow.dy, shadow.dx) * 180) / Math.PI + 360) % 360;
  return { blurRad, dist, dir: Math.round(deg * 60000) };
}

export function mapFontFamily(rawCssFont        )                                         {
  const first = rawCssFont.split(',')[0]?.trim().replace(/^["']|["']$/g, '') ?? 'Aptos';
  const mapped = METRIC_FONT_MAP[first.toLowerCase()];
  if (mapped) {
    return { font: mapped, substituted: mapped.toLowerCase() !== first.toLowerCase() };
  }
  return { font: first || 'Aptos', substituted: false };
}

export function parseCssColor(raw                    )                        {
  if (!raw) return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === 'transparent' || trimmed === 'none') return undefined;

  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(trimmed);
  if (hexMatch?.[1]) {
    const h = hexMatch[1];
    if (h.length === 3) {
      const r = h[0] ?? '0';
      const g = h[1] ?? '0';
      const b = h[2] ?? '0';
      return { hex: `${r}${r}${g}${g}${b}${b}`.toUpperCase(), alpha: 1 };
    }
    if (h.length === 6) {
      return { hex: h.toUpperCase(), alpha: 1 };
    }
    const alphaByte = Number.parseInt(h.slice(6, 8), 16);
    return { hex: h.slice(0, 6).toUpperCase(), alpha: alphaByte / 255 };
  }

  const rgbaMatch = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/.exec(
    trimmed,
  );
  if (rgbaMatch) {
    const r = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[1] ?? 0))));
    const g = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[2] ?? 0))));
    const b = Math.max(0, Math.min(255, Math.round(Number(rgbaMatch[3] ?? 0))));
    const rawA = rgbaMatch[4];
    let alpha = 1;
    if (rawA) {
      alpha = rawA.endsWith('%') ? Number(rawA.slice(0, -1)) / 100 : Number(rawA);
    }
    if (alpha <= 0.001) return undefined;
    const hex = [r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase();
    return { hex, alpha: Math.max(0, Math.min(1, alpha)) };
  }

  return undefined;
}

function renderSolidFill(color           )         {
  const alphaXml =
    color.alpha < 0.999 ? `<a:alpha val="${Math.round(color.alpha * 100000)}"/>` : '';
  return `<a:solidFill><a:srgbClr val="${color.hex}">${alphaXml}</a:srgbClr></a:solidFill>`;
}

function renderGradFill(grad                  )         {
  const stopsXml = grad.stops
    .map((s) => {
      const pos = Math.max(0, Math.min(100000, Math.round(s.posPct * 1000)));
      const alphaXml =
        s.color.alpha < 0.999 ? `<a:alpha val="${Math.round(s.color.alpha * 100000)}"/>` : '';
      return `<a:gs pos="${pos}"><a:srgbClr val="${s.color.hex}">${alphaXml}</a:srgbClr></a:gs>`;
    })
    .join('');
  return `<a:gradFill><a:gsLst>${stopsXml}</a:gsLst><a:lin ang="${cssAngleToOoxmlGradAngle(grad.angleDeg)}" scaled="0"/></a:gradFill>`;
}

function renderParagraphsXml(
  paragraphs                            ,
  fontScale        ,
)         {
  if (paragraphs.length === 0) {
    return '<a:p><a:endParaRPr lang="en-US"/></a:p>';
  }
  return paragraphs
    .map((p) => {
      const lnSpcXml = p.lineHeightPx
        ? `<a:lnSpc><a:spcPts val="${cssFontPxToHundredthsPt(p.lineHeightPx, fontScale)}"/></a:lnSpc>`
        : '';
      const bulletXml =
        p.bullet === 'char'
          ? '<a:buChar char="•"/>'
          : p.bullet === 'num'
            ? '<a:buAutoNum type="arabicPeriod"/>'
            : '<a:buNone/>';
      const pPr = `<a:pPr algn="${p.align}">${lnSpcXml}${bulletXml}</a:pPr>`;
      const runsXml = p.runs
        .map((r) => {
          const { font } = mapFontFamily(r.fontFamily);
          const sz = cssFontPxToHundredthsPt(r.fontSizePx, fontScale);
          const attrs = [
            'lang="en-US"',
            `sz="${sz}"`,
            r.bold ? 'b="1"' : '',
            r.italic ? 'i="1"' : '',
            r.underline ? 'u="sng"' : '',
            r.strike ? 'strike="sngStrike"' : '',
            r.letterSpacingPx
              ? `spc="${Math.round(r.letterSpacingPx * 0.75 * fontScale * 100)}"`
              : '',
          ]
            .filter(Boolean)
            .join(' ');
          const fillXml = renderSolidFill(r.color);
          const hiXml = r.highlight ? `<a:highlight>${renderSolidFill(r.highlight)}</a:highlight>` : '';
          const typeface = escapeXml(font);
          return `<a:r><a:rPr ${attrs}>${fillXml}${hiXml}<a:latin typeface="${typeface}"/><a:ea typeface="${typeface}"/><a:cs typeface="${typeface}"/></a:rPr><a:t>${escapeXml(r.text)}</a:t></a:r>`;
        })
        .join('');
      return `<a:p>${pPr}${runsXml}<a:endParaRPr lang="en-US"/></a:p>`;
    })
    .join('');
}

                      
                   
               
              
                              
 

function buildSlideXml(
  slide               ,
  mediaCounter                   ,
)                                                                                                       {
  const sx = SLIDE_WIDTH_EMU / Math.max(1, slide.widthPx);
  const sy = SLIDE_HEIGHT_EMU / Math.max(1, slide.heightPx);
  const fontScale = sy / EMU_PER_CSS_PX;

  const media               = [];
  const rels                                                      = [
    {
      id: 'rId1',
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout',
      target: '../slideLayouts/slideLayout1.xml',
    },
  ];
  let relIdCounter = 2;
  let shapeIdCounter = 2;

  const addMedia = (data        , ext                        )         => {
    const idx = ++mediaCounter.count;
    const rId = `rId${relIdCounter++}`;
    const fileName = `image${idx}.${ext}`;
    media.push({ fileName, data, rId, ext });
    rels.push({
      id: rId,
      type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image',
      target: `../media/${fileName}`,
    });
    return rId;
  };

  const shapesXml           = [];

  for (const node of slide.nodes) {
    const spId = shapeIdCounter++;
    const x = pxToEmu(node.rect.x, sx);
    const y = pxToEmu(node.rect.y, sy);
    const cx = Math.max(1, pxToEmu(node.rect.w, sx));
    const cy = Math.max(1, pxToEmu(node.rect.h, sy));
    const nameAttr = escapeXml(node.ueId ?? `${node.kind}-${spId}`);
    const descrAttr = node.ueId ? ` descr="${escapeXml(`ue-id:${node.ueId}`)}"` : '';

    if (node.kind === 'shape') {
      const rotAttr =
        node.rotationDeg && Math.abs(node.rotationDeg) > 0.01
          ? ` rot="${Math.round(((node.rotationDeg % 360) + 360) % 360 * 60000)}"`
          : '';
      const r = node.borderRadiusPx ?? 0;
      const isEllipse =
        r >= Math.min(node.rect.w, node.rect.h) / 2 - 0.5 &&
        Math.abs(node.rect.w - node.rect.h) < 1;
      const geomXml = isEllipse
        ? '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>'
        : r > 0.5
          ? `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${cssBorderRadiusToAdj(r, node.rect.w, node.rect.h)}"/></a:avLst></a:prstGeom>`
          : '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
      const fillXml = node.gradient
        ? renderGradFill(node.gradient)
        : node.fill
          ? renderSolidFill(node.fill)
          : '<a:noFill/>';
      const lnXml =
        node.borderColor && (node.borderWidthPx ?? 0) > 0
          ? `<a:ln w="${Math.max(1, pxToEmu(node.borderWidthPx ?? 1, sx))}">${renderSolidFill(node.borderColor)}</a:ln>`
          : '<a:ln><a:noFill/></a:ln>';
      let effectXml = '';
      if (node.shadow) {
        const sh = cssBoxShadowToOuterShdw(node.shadow, sx);
        const alphaXml =
          node.shadow.color.alpha < 0.999
            ? `<a:alpha val="${Math.round(node.shadow.color.alpha * 100000)}"/>`
            : '';
        effectXml = `<a:effectLst><a:outerShdw blurRad="${sh.blurRad}" dist="${sh.dist}" dir="${sh.dir}" algn="tl" rotWithShape="0"><a:srgbClr val="${node.shadow.color.hex}">${alphaXml}</a:srgbClr></a:outerShdw></a:effectLst>`;
      }

      shapesXml.push(
        `<p:sp>` +
          `<p:nvSpPr><p:cNvPr id="${spId}" name="${nameAttr}"${descrAttr}/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
          `<p:spPr><a:xfrm${rotAttr}><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>${geomXml}${fillXml}${lnXml}${effectXml}</p:spPr>` +
          `</p:sp>`,
      );
    } else if (node.kind === 'text') {
      const rotAttr =
        node.rotationDeg && Math.abs(node.rotationDeg) > 0.01
          ? ` rot="${Math.round(((node.rotationDeg % 360) + 360) % 360 * 60000)}"`
          : '';
      // +4% width safety buffer for non-system web fonts to avoid PowerPoint last-word wrap
      const bufferedCx = node.usesWebFont
        ? Math.min(SLIDE_WIDTH_EMU - Math.max(0, x), Math.round(cx * 1.04))
        : cx;
      const anchor = node.vAlign ?? 't';
      const paragraphsXml = renderParagraphsXml(node.paragraphs, fontScale);

      shapesXml.push(
        `<p:sp>` +
          `<p:nvSpPr><p:cNvPr id="${spId}" name="${nameAttr}"${descrAttr}/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
          `<p:spPr><a:xfrm${rotAttr}><a:off x="${x}" y="${y}"/><a:ext cx="${Math.max(1, bufferedCx)}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>` +
          `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${anchor}"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paragraphsXml}</p:txBody>` +
          `</p:sp>`,
      );
    } else if (node.kind === 'table') {
      const gridCols = node.colWidthsPx
        .map((w) => `<a:gridCol w="${Math.max(1, pxToEmu(w, sx))}"/>`)
        .join('');
      const rowCount = node.rowHeightsPx.length;
      const colCount = node.colWidthsPx.length;
      const cellMap = new Map                     ();
      for (const cell of node.cells) {
        cellMap.set(`${cell.row}:${cell.col}`, cell);
      }

      const rowsXml           = [];
      for (let r = 0; r < rowCount; r++) {
        const hEmu = Math.max(1, pxToEmu(node.rowHeightsPx[r] ?? 32, sy));
        const tcsXml           = [];
        for (let c = 0; c < colCount; c++) {
          const cell = cellMap.get(`${r}:${c}`);
          const tcAttrs = [
            cell && cell.colSpan > 1 ? `gridSpan="${cell.colSpan}"` : '',
            cell && cell.rowSpan > 1 ? `rowSpan="${cell.rowSpan}"` : '',
            cell?.hMerge ? 'hMerge="1"' : '',
            cell?.vMerge ? 'vMerge="1"' : '',
          ]
            .filter(Boolean)
            .join(' ');
          const fillXml = cell?.fill ? renderSolidFill(cell.fill) : '<a:noFill/>';
          const borderXml =
            cell?.borderColor && (cell.borderWidthPx ?? 1) > 0
              ? ['lnL', 'lnR', 'lnT', 'lnB']
                  .map(
                    (side) =>
                      `<a:${side} w="${Math.max(1, pxToEmu(cell.borderWidthPx ?? 1, sx))}">${renderSolidFill(cell.borderColor )}</a:${side}>`,
                  )
                  .join('')
              : '';
          const anchor = cell?.vAlign ?? 'ctr';
          const pXml = renderParagraphsXml(cell?.paragraphs ?? [], fontScale);
          tcsXml.push(
            `<a:tc${tcAttrs ? ` ${tcAttrs}` : ''}>` +
              `<a:txBody><a:bodyPr lIns="38100" tIns="19050" rIns="38100" bIns="19050" anchor="${anchor}"/><a:lstStyle/>${pXml}</a:txBody>` +
              `<a:tcPr anchor="${anchor}">${borderXml}${fillXml}</a:tcPr>` +
              `</a:tc>`,
          );
        }
        rowsXml.push(`<a:tr h="${hEmu}">${tcsXml.join('')}</a:tr>`);
      }

      shapesXml.push(
        `<p:graphicFrame>` +
          `<p:nvGraphicFramePr><p:cNvPr id="${spId}" name="${nameAttr}"${descrAttr}/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>` +
          `<p:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></p:xfrm>` +
          `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table">` +
          `<a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${gridCols}</a:tblGrid>${rowsXml.join('')}</a:tbl>` +
          `</a:graphicData></a:graphic>` +
          `</p:graphicFrame>`,
      );
    } else if (node.kind === 'svg') {
      const pngBuf = node.pngFallbackBase64
        ? Buffer.from(node.pngFallbackBase64, 'base64')
        : TRANSPARENT_1X1_PNG;
      const pngRId = addMedia(pngBuf, 'png');
      let extLstXml = '';
      if (!node.rasterOnly) {
        const svgRId = addMedia(Buffer.from(node.svgMarkup, 'utf8'), 'svg');
        extLstXml =
          `<a:extLst>` +
          `<a:ext uri="{28A0092B-C50C-407E-A947-70E740481C1C}"><a14:useLocalDpi xmlns:a14="http://schemas.microsoft.com/office/drawing/2010/main" val="0"/></a:ext>` +
          `<a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main" r:embed="${svgRId}"/></a:ext>` +
          `</a:extLst>`;
      }
      shapesXml.push(
        `<p:pic>` +
          `<p:nvPicPr><p:cNvPr id="${spId}" name="${nameAttr}"${descrAttr}/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>` +
          `<p:blipFill><a:blip r:embed="${pngRId}">${extLstXml}</a:blip><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
          `<p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
          `</p:pic>`,
      );
    } else if (node.kind === 'image') {
      const ext = node.mime === 'image/jpeg' ? 'jpeg' : 'png';
      const imgRId = addMedia(Buffer.from(node.dataBase64, 'base64'), ext);
      const rotAttr =
        node.rotationDeg && Math.abs(node.rotationDeg) > 0.01
          ? ` rot="${Math.round(((node.rotationDeg % 360) + 360) % 360 * 60000)}"`
          : '';
      const srcRectXml = node.srcRect
        ? `<a:srcRect l="${Math.round(node.srcRect.l)}" t="${Math.round(node.srcRect.t)}" r="${Math.round(node.srcRect.r)}" b="${Math.round(node.srcRect.b)}"/>`
        : '';
      shapesXml.push(
        `<p:pic>` +
          `<p:nvPicPr><p:cNvPr id="${spId}" name="${nameAttr}"${descrAttr}/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>` +
          `<p:blipFill><a:blip r:embed="${imgRId}"/>${srcRectXml}<a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
          `<p:spPr><a:xfrm${rotAttr}><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
          `</p:pic>`,
      );
    }
  }

  let notesXml                    ;
  let notesRelsXml                    ;
  const bgXml = slide.background
    ? `<p:bg><p:bgPr>${renderSolidFill(slide.background)}<a:effectLst/></p:bgPr></p:bg>`
    : '';

  const slideXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
    `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
    `<p:cSld>${bgXml}<p:spTree>` +
    `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
    `<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>` +
    `${shapesXml.join('')}` +
    `</p:spTree></p:cSld>` +
    `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
    `</p:sld>`;

  if (slide.notes && slide.notes.trim().length > 0) {
    notesXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<p:notes xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
      `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
      `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
      `<p:cSld><p:spTree>` +
      `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
      `<p:grpSpPr/>` +
      `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>` +
      `<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>${escapeXml(slide.notes.trim())}</a:t></a:r></a:p></p:txBody></p:sp>` +
      `</p:spTree></p:cSld></p:notes>`;
  }

  const relsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    rels
      .map((r) => `<Relationship Id="${r.id}" Type="${r.type}" Target="${r.target}"/>`)
      .join('') +
    `</Relationships>`;

  return { slideXml, relsXml, media, notesXml, notesRelsXml };
}

/**
 * Packages normalized SlideLayoutIR[] into a standards-compliant ECMA-376 .pptx buffer (zero deps).
 */
export function buildPptxFromSlides(slides                          )         {
  if (slides.length === 0) {
    throw new Error('Cannot build PPTX with zero slides');
  }

  const entries                  = [];
  const mediaCounter = { count: 0 };
  const slideOverrides           = [];
  const presRels           = [
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/>`,
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>`,
  ];
  const sldIdLst           = [];

  for (let i = 0; i < slides.length; i++) {
    const slide = slides[i] ;
    const slideNum = i + 1;
    const built = buildSlideXml(slide, mediaCounter);

    let slideRelsXml = built.relsXml;
    if (built.notesXml) {
      const notesRelTag = `<Relationship Id="rIdNotes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide${slideNum}.xml"/>`;
      slideRelsXml = slideRelsXml.replace('</Relationships>', `${notesRelTag}</Relationships>`);
      entries.push({
        name: `ppt/notesSlides/notesSlide${slideNum}.xml`,
        data: built.notesXml,
      });
      entries.push({
        name: `ppt/notesSlides/_rels/notesSlide${slideNum}.xml.rels`,
        data:
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="../slides/slide${slideNum}.xml"/>` +
          `</Relationships>`,
      });
      slideOverrides.push(
        `<Override PartName="/ppt/notesSlides/notesSlide${slideNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.notesSlide+xml"/>`,
      );
    }

    entries.push({ name: `ppt/slides/slide${slideNum}.xml`, data: built.slideXml });
    entries.push({ name: `ppt/slides/_rels/slide${slideNum}.xml.rels`, data: slideRelsXml });
    for (const m of built.media) {
      entries.push({ name: `ppt/media/${m.fileName}`, data: m.data });
    }

    const rId = `rId${slideNum + 2}`;
    presRels.push(
      `<Relationship Id="${rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide${slideNum}.xml"/>`,
    );
    sldIdLst.push(`<p:sldId id="${256 + i}" r:id="${rId}"/>`);
    slideOverrides.push(
      `<Override PartName="/ppt/slides/slide${slideNum}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>`,
    );
  }

  entries.push(
    {
      name: '[Content_Types].xml',
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Default Extension="xml" ContentType="application/xml"/>` +
        `<Default Extension="png" ContentType="image/png"/>` +
        `<Default Extension="jpeg" ContentType="image/jpeg"/>` +
        `<Default Extension="svg" ContentType="image/svg+xml"/>` +
        `<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>` +
        `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>` +
        `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>` +
        `<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>` +
        `${slideOverrides.join('')}` +
        `</Types>`,
    },
    {
      name: '_rels/.rels',
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/>` +
        `</Relationships>`,
    },
    {
      name: 'ppt/presentation.xml',
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<p:presentation xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
        `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
        `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" saveSubsetFonts="1">` +
        `<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>` +
        `<p:sldIdLst>${sldIdLst.join('')}</p:sldIdLst>` +
        `<p:sldSz cx="${SLIDE_WIDTH_EMU}" cy="${SLIDE_HEIGHT_EMU}"/>` +
        `<p:notesSz cx="${SLIDE_HEIGHT_EMU}" cy="${SLIDE_WIDTH_EMU}"/>` +
        `</p:presentation>`,
    },
    {
      name: 'ppt/_rels/presentation.xml.rels',
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `${presRels.join('')}` +
        `</Relationships>`,
    },
    {
      name: 'ppt/slideMasters/slideMaster1.xml',
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<p:sldMaster xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
        `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
        `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main">` +
        `<p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>` +
        `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
        `<p:grpSpPr/></p:spTree></p:cSld>` +
        `<p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/>` +
        `<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>` +
        `</p:sldMaster>`,
    },
    {
      name: 'ppt/slideMasters/_rels/slideMaster1.xml.rels',
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/>` +
        `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/>` +
        `</Relationships>`,
    },
    {
      name: 'ppt/slideLayouts/slideLayout1.xml',
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<p:sldLayout xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
        `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ` +
        `xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" type="blank" preserve="1">` +
        `<p:cSld name="Blank"><p:spTree>` +
        `<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>` +
        `<p:grpSpPr/></p:spTree></p:cSld>` +
        `<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr>` +
        `</p:sldLayout>`,
    },
    {
      name: 'ppt/slideLayouts/_rels/slideLayout1.xml.rels',
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/>` +
        `</Relationships>`,
    },
    {
      name: 'ppt/theme/theme1.xml',
      data:
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Antigravity">` +
        `<a:themeElements>` +
        `<a:clrScheme name="Antigravity">` +
        `<a:dk1><a:srgbClr val="141413"/></a:dk1><a:lt1><a:srgbClr val="FAF9F5"/></a:lt1>` +
        `<a:dk2><a:srgbClr val="3D3D3A"/></a:dk2><a:lt2><a:srgbClr val="EFECE4"/></a:lt2>` +
        `<a:accent1><a:srgbClr val="D97757"/></a:accent1><a:accent2><a:srgbClr val="5C7B99"/></a:accent2>` +
        `<a:accent3><a:srgbClr val="6A8E7F"/></a:accent3><a:accent4><a:srgbClr val="B68D40"/></a:accent4>` +
        `<a:accent5><a:srgbClr val="8C6D8A"/></a:accent5><a:accent6><a:srgbClr val="7A7A74"/></a:accent6>` +
        `<a:hlink><a:srgbClr val="2B6CB0"/></a:hlink><a:folHlink><a:srgbClr val="6B46C1"/></a:folHlink>` +
        `</a:clrScheme>` +
        `<a:fontScheme name="Antigravity"><a:majorFont><a:latin typeface="Aptos"/><a:ea typeface="PingFang SC"/><a:cs typeface="Aptos"/></a:majorFont><a:minorFont><a:latin typeface="Aptos"/><a:ea typeface="PingFang SC"/><a:cs typeface="Aptos"/></a:minorFont></a:fontScheme>` +
        `<a:fmtScheme name="Antigravity"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="9525"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="28575"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>` +
        `</a:themeElements></a:theme>`,
    },
  );

  return createZipBuffer(entries);
}

/**
 * Mode B: Pixel-perfect Screenshot PPTX with searchable speaker notes.
 */
export function buildScreenshotPptx(slides                                 )         {
  const irSlides                  = slides.map((s) => ({
    id: s.id,
    title: s.title,
    widthPx: CANONICAL_SLIDE_WIDTH_PX,
    heightPx: CANONICAL_SLIDE_HEIGHT_PX,
    notes: s.notes,
    nodes: [
      {
        kind: 'image',
        ueId: `${s.id}-raster`,
        rect: { x: 0, y: 0, w: CANONICAL_SLIDE_WIDTH_PX, h: CANONICAL_SLIDE_HEIGHT_PX },
        mime: 'image/png',
        dataBase64: s.pngBuffer.toString('base64'),
      },
    ],
  }));
  return buildPptxFromSlides(irSlides);
}

/**
 * Browser-side script injected via CDP to extract stacking-sorted DOM geometry, computed styles,
 * Range.getClientRects() inline text runs, tables, resolved SVGs, and selective-raster markers.
 */
export const EXTRACT_SLIDE_IR_SCRIPT = `(() => {
  const root = document.querySelector('[data-slide-root]') || document.body;
  const rootRect = root.getBoundingClientRect();
  const slideW = Math.round(rootRect.width) || 1280;
  const slideH = Math.round(rootRect.height) || 720;

  function parseColor(str) {
    if (!str || str === 'transparent' || str === 'none') return null;
    const m = /^rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,/\\s]+([\\d.]+))?\\s*\\)$/i.exec(str.trim());
    if (!m) return null;
    const a = m[4] !== undefined ? Number(m[4]) : 1;
    if (a <= 0.001) return null;
    const hex = [m[1], m[2], m[3]].map(v => Math.max(0, Math.min(255, Math.round(Number(v)))).toString(16).padStart(2, '0')).join('').toUpperCase();
    return { hex, alpha: Math.max(0, Math.min(1, a)) };
  }

  function parseLinearGradient(bgImg) {
    if (!bgImg || !bgImg.startsWith('linear-gradient(')) return null;
    const inner = bgImg.slice('linear-gradient('.length, -1);
    const parts = [];
    let depth = 0, start = 0;
    for (let i = 0; i < inner.length; i++) {
      if (inner[i] === '(') depth++;
      else if (inner[i] === ')') depth--;
      else if (inner[i] === ',' && depth === 0) {
        parts.push(inner.slice(start, i).trim());
        start = i + 1;
      }
    }
    parts.push(inner.slice(start).trim());
    let angleDeg = 180;
    let idx = 0;
    const dirPart = parts[0] || '';
    const degMatch = /^(-?[\\d.]+)deg$/.exec(dirPart);
    if (degMatch) { angleDeg = Number(degMatch[1]); idx = 1; }
    else if (dirPart.startsWith('to ')) {
      const map = { 'to top': 0, 'to right': 90, 'to bottom': 180, 'to left': 270, 'to top right': 45, 'to bottom right': 135, 'to bottom left': 225, 'to top left': 315 };
      angleDeg = map[dirPart] ?? 180;
      idx = 1;
    }
    const stopParts = parts.slice(idx);
    const stops = [];
    for (let i = 0; i < stopParts.length; i++) {
      const sp = stopParts[i];
      const pctMatch = /([\\d.]+)%\\s*$/.exec(sp);
      const posPct = pctMatch ? Number(pctMatch[1]) : (stopParts.length > 1 ? (i / (stopParts.length - 1)) * 100 : 0);
      const colorStr = pctMatch ? sp.slice(0, pctMatch.index).trim() : sp;
      const col = parseColor(colorStr);
      if (col) stops.push({ posPct, color: col });
    }
    return stops.length >= 2 ? { angleDeg, stops } : null;
  }

  function parseBoxShadow(str) {
    if (!str || str === 'none' || str.includes('inset')) return null;
    const colorMatch = /(rgba?\\([^)]+\\))/.exec(str);
    const color = colorMatch ? parseColor(colorMatch[1]) : null;
    if (!color) return null;
    const rest = str.replace(colorMatch[1], '').trim().split(/\\s+/).map(s => parseFloat(s));
    if (rest.length < 2 || Number.isNaN(rest[0]) || Number.isNaN(rest[1])) return null;
    return { dx: rest[0], dy: rest[1], blur: Number.isNaN(rest[2]) ? 0 : rest[2], color };
  }

  function mapAlign(a) {
    if (a === 'center') return 'ctr';
    if (a === 'right' || a === 'end') return 'r';
    if (a === 'justify') return 'just';
    return 'l';
  }

  function extractRotationAndRect(el, cs) {
    const r = el.getBoundingClientRect();
    const base = { x: r.left - rootRect.left, y: r.top - rootRect.top, w: r.width, h: r.height };
    const tf = cs.transform;
    if (!tf || tf === 'none') return { rect: base, rotationDeg: 0, complexTransform: false };
    if (tf.startsWith('matrix3d(')) return { rect: base, rotationDeg: 0, complexTransform: true };
    const m = /^matrix\\(([^)]+)\\)$/.exec(tf);
    if (!m) return { rect: base, rotationDeg: 0, complexTransform: false };
    const [a, b, c, d] = m[1].split(',').map(Number);
    if (Math.abs(a * c + b * d) > 1e-3) return { rect: base, rotationDeg: 0, complexTransform: true };
    const rot = Math.atan2(b, a) * 180 / Math.PI;
    const sx = Math.hypot(a, b), sy = Math.hypot(c, d);
    const w = el.offsetWidth * sx || base.w;
    const h = el.offsetHeight * sy || base.h;
    const cx = base.x + base.w / 2, cy = base.y + base.h / 2;
    return { rect: { x: cx - w / 2, y: cy - h / 2, w, h }, rotationDeg: rot, complexTransform: false };
  }

  function zOrderChildren(el) {
    const kids = Array.from(el.children);
    return kids.map((child, idx) => {
      const cs = getComputedStyle(child);
      const z = cs.position !== 'static' && cs.zIndex !== 'auto' ? Number(cs.zIndex) : 0;
      return { child, z: Number.isNaN(z) ? 0 : z, idx };
    }).sort((a, b) => (a.z - b.z) || (a.idx - b.idx)).map(x => x.child);
  }

  const nodes = [];
  const rasterRequests = [];
  const warnings = [];

  function walk(el) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) <= 0.001) return;
    const tag = el.tagName.toLowerCase();
    if (tag === 'script' || tag === 'style' || tag === 'noscript') return;

    const ueId = el.getAttribute('data-ue-id') || undefined;
    const { rect, rotationDeg, complexTransform } = extractRotationAndRect(el, cs);
    if (rect.w < 0.5 || rect.h < 0.5) return;

    if (tag === 'table') {
      const rows = Array.from(el.querySelectorAll('tr'));
      const rowHeightsPx = rows.map(tr => tr.getBoundingClientRect().height || 28);
      const cells = [];
      const colWidths = [];
      rows.forEach((tr, rIdx) => {
        let cIdx = 0;
        for (const td of Array.from(tr.children)) {
          const tdCs = getComputedStyle(td);
          const tdRect = td.getBoundingClientRect();
          const colSpan = Number(td.getAttribute('colspan') || 1);
          const rowSpan = Number(td.getAttribute('rowspan') || 1);
          if (!colWidths[cIdx] && colSpan === 1) colWidths[cIdx] = tdRect.width;
          cells.push({
            row: rIdx, col: cIdx, rowSpan, colSpan,
            fill: parseColor(tdCs.backgroundColor) || undefined,
            borderColor: parseColor(tdCs.borderBottomColor) || undefined,
            borderWidthPx: parseFloat(tdCs.borderBottomWidth) || 0,
            paragraphs: [{
              align: mapAlign(tdCs.textAlign),
              runs: [{
                text: (td.textContent || '').trim(),
                fontFamily: tdCs.fontFamily,
                fontSizePx: parseFloat(tdCs.fontSize) || 14,
                bold: Number(tdCs.fontWeight) >= 600 || td.tagName.toLowerCase() === 'th',
                italic: tdCs.fontStyle === 'italic',
                underline: tdCs.textDecorationLine.includes('underline'),
                strike: tdCs.textDecorationLine.includes('line-through'),
                color: parseColor(tdCs.color) || { hex: '141413', alpha: 1 },
              }],
            }],
          });
          cIdx += colSpan;
        }
      });
      if (colWidths.length > 0 && rowHeightsPx.length > 0) {
        nodes.push({ kind: 'table', ueId, rect, colWidthsPx: colWidths, rowHeightsPx, cells });
      }
      return;
    }

    if (tag === 'svg') {
      const clone = el.cloneNode(true);
      clone.setAttribute('width', String(Math.round(rect.w)));
      clone.setAttribute('height', String(Math.round(rect.h)));
      if (!clone.getAttribute('xmlns')) clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
      const hasForeign = Boolean(el.querySelector('foreignObject'));
      const nodeIdx = nodes.length;
      nodes.push({ kind: 'svg', ueId, rect, svgMarkup: clone.outerHTML, rasterOnly: hasForeign });
      rasterRequests.push({ nodeIdx, rect, kind: 'svg' });
      return;
    }

    if (tag === 'canvas') {
      try {
        const dataUrl = el.toDataURL('image/png');
        const b64 = dataUrl.split(',')[1];
        if (b64) nodes.push({ kind: 'image', ueId, rect, rotationDeg, mime: 'image/png', dataBase64: b64 });
      } catch { warnings.push('Skipped tainted canvas ' + (ueId || 'canvas')); }
      return;
    }

    if (tag === 'img') {
      const nodeIdx = nodes.length;
      nodes.push({ kind: 'image', ueId, rect, rotationDeg, mime: 'image/png', dataBase64: '' });
      rasterRequests.push({ nodeIdx, rect, kind: 'image' });
      return;
    }

    const bg = parseColor(cs.backgroundColor);
    const grad = parseLinearGradient(cs.backgroundImage);
    const borderW = parseFloat(cs.borderTopWidth) || 0;
    const borderCol = borderW > 0 ? parseColor(cs.borderTopColor) : null;
    const radius = parseFloat(cs.borderTopLeftRadius) || 0;
    const shadow = parseBoxShadow(cs.boxShadow);

    const hasComplexEffects =
      complexTransform ||
      (cs.backdropFilter && cs.backdropFilter !== 'none') ||
      (cs.mixBlendMode && cs.mixBlendMode !== 'normal') ||
      (cs.clipPath && cs.clipPath !== 'none') ||
      (cs.filter && cs.filter !== 'none') ||
      (cs.backgroundImage && (cs.backgroundImage.includes('radial-gradient') || cs.backgroundImage.includes('conic-gradient')));

    if (el !== root && hasComplexEffects) {
      const nodeIdx = nodes.length;
      nodes.push({ kind: 'image', ueId, rect, mime: 'image/png', dataBase64: '' });
      rasterRequests.push({ nodeIdx, rect, kind: 'complex-backdrop', selector: ueId ? '[data-ue-id="' + ueId + '"]' : null });
    } else if (el !== root && (bg || grad || borderCol || shadow)) {
      nodes.push({
        kind: 'shape', ueId, rect, rotationDeg,
        fill: bg || undefined,
        gradient: grad || undefined,
        borderColor: borderCol || undefined,
        borderWidthPx: borderW || undefined,
        borderRadiusPx: radius || undefined,
        shadow: shadow || undefined,
      });
    }

    const directTextNodes = Array.from(el.childNodes).filter(n => n.nodeType === 3 && n.textContent && n.textContent.trim().length > 0);
    const allInlineChildren = Array.from(el.children).every(c => {
      const d = getComputedStyle(c).display;
      return d.startsWith('inline') || c.tagName.toLowerCase() === 'br';
    });

    if (directTextNodes.length > 0 && allInlineChildren) {
      const range = document.createRange();
      range.selectNodeContents(el);
      const clientRects = Array.from(range.getClientRects()).filter(cr => cr.width > 0 && cr.height > 0);
      let textRect = rect;
      if (clientRects.length > 0) {
        const minX = Math.min(...clientRects.map(cr => cr.left)) - rootRect.left;
        const minY = Math.min(...clientRects.map(cr => cr.top)) - rootRect.top;
        const maxX = Math.max(...clientRects.map(cr => cr.right)) - rootRect.left;
        const maxY = Math.max(...clientRects.map(cr => cr.bottom)) - rootRect.top;
        textRect = { x: minX, y: minY, w: Math.max(4, maxX - minX), h: Math.max(4, maxY - minY) };
      }
      const runs = [];
      const walkInline = (node, styleEl) => {
        if (node.nodeType === 3) {
          let txt = (node.textContent || '').replace(/\\s+/g, ' ');
          if (!txt.trim()) return;
          const s = getComputedStyle(styleEl);
          if (s.textTransform === 'uppercase') txt = txt.toUpperCase();
          else if (s.textTransform === 'lowercase') txt = txt.toLowerCase();
          runs.push({
            text: txt,
            fontFamily: s.fontFamily,
            fontSizePx: parseFloat(s.fontSize) || 16,
            bold: Number(s.fontWeight) >= 600,
            italic: s.fontStyle === 'italic',
            underline: s.textDecorationLine.includes('underline'),
            strike: s.textDecorationLine.includes('line-through'),
            color: parseColor(s.color) || { hex: '141413', alpha: 1 },
            letterSpacingPx: parseFloat(s.letterSpacing) || 0,
          });
        } else if (node.nodeType === 1) {
          for (const child of Array.from(node.childNodes)) walkInline(child, node);
        }
      };
      walkInline(el, el);
      if (runs.length > 0) {
        if (el.scrollHeight > el.clientHeight + 2 && cs.overflowY === 'hidden') {
          warnings.push('Text overflow clipped in ' + (ueId || tag));
        }
        nodes.push({
          kind: 'text', ueId, rect: textRect, rotationDeg,
          usesWebFont: !/^(arial|helvetica|georgia|times|consolas|menlo|calibri|aptos)/i.test(cs.fontFamily),
          paragraphs: [{
            align: mapAlign(cs.textAlign),
            lineHeightPx: parseFloat(cs.lineHeight) || undefined,
            bullet: tag === 'li' ? 'char' : undefined,
            runs,
          }],
        });
      }
      return;
    }

    for (const child of zOrderChildren(el)) {
      walk(child);
    }
  }

  walk(root);

  const rootBg = parseColor(getComputedStyle(root).backgroundColor) || parseColor(getComputedStyle(document.body).backgroundColor) || { hex: 'FAF9F5', alpha: 1 };
  const notesEl = document.querySelector('[data-speaker-notes], aside.speaker-notes');
  const notes = notesEl ? (notesEl.textContent || '').trim() : undefined;

  return {
    widthPx: slideW,
    heightPx: slideH,
    background: rootBg,
    notes,
    nodes,
    rasterRequests,
    warnings,
  };
})()`;

                                
                  
                   
                         
                 
                       
                                                                         
                     
 

/**
 * Extracts a Chromium-measured SlideLayoutIR including selective 2x PNG rasterizations
 * for SVGs (asvg:svgBlip fallback), images, and complex CSS effects.
 */
export async function extractSlideIRWithCdp(
  cdp              ,
  slideId        ,
  title        ,
  html        ,
)                         {
  await cdp.setViewport(CANONICAL_SLIDE_WIDTH_PX, CANONICAL_SLIDE_HEIGHT_PX, 1, false);
  await cdp.setContent(html);

  const extracted = await cdp.evaluate                      (EXTRACT_SLIDE_IR_SCRIPT);
  const warnings = [...(extracted.warnings ?? [])];

  // Capture 2x PNG clips for SVGs, images, and selective-rasterized complex backdrops
  for (const req of extracted.rasterRequests ?? []) {
    const node = extracted.nodes[req.nodeIdx];
    if (!node) continue;
    try {
      const png = await cdp.screenshot({
        format: 'png',
        omitBackground: true,
        clip: {
          x: Math.max(0, req.rect.x),
          y: Math.max(0, req.rect.y),
          width: Math.max(1, req.rect.w),
          height: Math.max(1, req.rect.h),
          scale: 2,
        },
      });
      if (node.kind === 'svg') {
        node.pngFallbackBase64 = png.toString('base64');
      } else if (node.kind === 'image') {
        node.dataBase64 = png.toString('base64');
      }
    } catch (err) {
      warnings.push(`Raster fallback failed for ${req.kind}: ${String(err)}`);
    }
  }

  return {
    id: slideId,
    title,
    widthPx: extracted.widthPx || CANONICAL_SLIDE_WIDTH_PX,
    heightPx: extracted.heightPx || CANONICAL_SLIDE_HEIGHT_PX,
    background: extracted.background,
    notes: extracted.notes,
    nodes: extracted.nodes,
    warnings,
  };
}

/**
 * Pure-Node fallback HTML -> SlideLayoutIR parser when Chromium is absent.
 * Preserves headings, paragraphs, list items, inline SVGs, and data-ue-id anchors
 * so basic editable PPTX generation works even with zero external engines installed.
 */
export function extractFallbackSlideIRFromHtml(
  slideId        ,
  title        ,
  html        ,
)                {
  const nodes                = [];
  const warnings = [
    'Chromium not detected: used pure-Node static HTML fallback layout for PPTX (install Chrome/Chromium for pixel-accurate CSS layout extraction).',
  ];

  const bgMatch = /background(?:-color)?\s*:\s*(#[0-9a-f]{3,8}|rgba?\([^)]+\))/i.exec(html);
  const background = parseCssColor(bgMatch?.[1]) ?? { hex: 'FAF9F5', alpha: 1 };

  const cleaned = html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '');

  // Extract inline SVGs first
  let svgY = 120;
  const svgRegex = /<svg\b[^>]*>[\s\S]*?<\/svg>/gi;
  let svgMatch                        ;
  while ((svgMatch = svgRegex.exec(cleaned)) !== null) {
    const markup = svgMatch[0];
    const ueId = /data-ue-id=["']([^"']+)["']/.exec(markup)?.[1];
    nodes.push({
      kind: 'svg',
      ueId,
      rect: { x: 820, y: svgY, w: 380, h: 240 },
      svgMarkup: markup.includes('xmlns=')
        ? markup
        : markup.replace('<svg', '<svg xmlns="http://www.w3.org/2000/svg"'),
    });
    svgY += 260;
  }

  // Extract headings, paragraphs, and list items sequentially
  const blockRegex = /<(h1|h2|h3|p|li)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let cursorY = 72;
  let match                        ;
  while ((match = blockRegex.exec(cleaned)) !== null) {
    const tag = (match[1] ?? 'p').toLowerCase();
    const attrs = match[2] ?? '';
    const innerText = (match[3] ?? '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/\s+/g, ' ')
      .trim();
    if (!innerText) continue;

    const ueId = /data-ue-id=["']([^"']+)["']/.exec(attrs)?.[1];
    const fontSizePx = tag === 'h1' ? 44 : tag === 'h2' ? 32 : tag === 'h3' ? 24 : 20;
    const bold = tag === 'h1' || tag === 'h2' || tag === 'h3';
    const boxWidth = nodes.some((n) => n.kind === 'svg') ? 700 : 1120;
    const estLines = Math.max(1, Math.ceil((innerText.length * fontSizePx * 0.56) / boxWidth));
    const boxHeight = Math.round(estLines * fontSizePx * 1.45) + 8;

    nodes.push({
      kind: 'text',
      ueId,
      rect: { x: 80, y: cursorY, w: boxWidth, h: boxHeight },
      paragraphs: [
        {
          align: 'l',
          lineHeightPx: Math.round(fontSizePx * 1.35),
          bullet: tag === 'li' ? 'char' : undefined,
          runs: [
            {
              text: innerText,
              fontFamily: 'Aptos',
              fontSizePx,
              bold,
              italic: false,
              underline: false,
              strike: false,
              color: { hex: '141413', alpha: 1 },
            },
          ],
        },
      ],
    });
    cursorY += boxHeight + (tag === 'h1' ? 24 : 14);
    if (cursorY > CANONICAL_SLIDE_HEIGHT_PX - 40) break;
  }

  return {
    id: slideId,
    title,
    widthPx: CANONICAL_SLIDE_WIDTH_PX,
    heightPx: CANONICAL_SLIDE_HEIGHT_PX,
    background,
    nodes,
    warnings,
  };
}
