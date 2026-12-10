/*
 * SCTCC Syllabus Builder — a small Word (.docx) writer
 *
 * Builds a Word document in the browser, with no add-ons: a .docx file is a zip of XML
 * files, written here without compression. Supports what the AASC review document needs:
 * a title, headings, paragraphs with bold and italic runs, bulleted and numbered items
 * (with sub-items), a two-column details table, Word tracked changes (insertions and
 * deletions), and a footer line.
 *
 * Use:
 *   const doc = SCTCC.docx.create({ title, author, footer });
 *   doc.heading("Proposed changes", 1);
 *   doc.paragraph([{ text: "Plain " }, { text: "bold", bold: true }]);
 *   doc.paragraph([{ text: "kept " }, { text: "new", ins: true }, { text: "old", del: true }]);
 *   doc.listItem([{ text: "A bullet" }], { level: 0, numbered: false });
 *   doc.table([["Section", "Academic Integrity"], ...]);
 *   const blob = doc.toBlob();
 */
(function () {
  "use strict";

  /* ---------------- zip (stored, no compression) ---------------- */

  const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
      table[n] = c >>> 0;
    }
    return table;
  })();

  function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
  }

  /* files: [{ name, text }] -> Uint8Array of a zip archive */
  function zip(files) {
    const encoder = new TextEncoder();
    const chunks = [];
    const central = [];
    let offset = 0;
    const now = new Date();
    const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
    const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

    files.forEach((file) => {
      const name = encoder.encode(file.name);
      const data = encoder.encode(file.text);
      const crc = crc32(data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034B50, true);
      local.setUint16(4, 20, true);
      local.setUint16(6, 0x0800, true);      /* UTF-8 names */
      local.setUint16(8, 0, true);           /* stored */
      local.setUint16(10, dosTime, true);
      local.setUint16(12, dosDate, true);
      local.setUint32(14, crc, true);
      local.setUint32(18, data.length, true);
      local.setUint32(22, data.length, true);
      local.setUint16(26, name.length, true);
      local.setUint16(28, 0, true);
      chunks.push(new Uint8Array(local.buffer), name, data);

      const entry = new DataView(new ArrayBuffer(46));
      entry.setUint32(0, 0x02014B50, true);
      entry.setUint16(4, 20, true);
      entry.setUint16(6, 20, true);
      entry.setUint16(8, 0x0800, true);
      entry.setUint16(10, 0, true);
      entry.setUint16(12, dosTime, true);
      entry.setUint16(14, dosDate, true);
      entry.setUint32(16, crc, true);
      entry.setUint32(20, data.length, true);
      entry.setUint32(24, data.length, true);
      entry.setUint16(28, name.length, true);
      entry.setUint32(42, offset, true);
      central.push(new Uint8Array(entry.buffer), name);
      offset += 30 + name.length + data.length;
    });

    const centralSize = central.reduce((sum, part) => sum + part.length, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054B50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, centralSize, true);
    end.setUint32(16, offset, true);

    const parts = [...chunks, ...central, new Uint8Array(end.buffer)];
    const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    parts.forEach((part) => { out.set(part, at); at += part.length; });
    return out;
  }

  /* ---------------- Word XML ---------------- */

  const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

  function xml(text) {
    return String(text)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
      /* characters Word does not allow in XML */
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");
  }

  const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W}">
  <w:docDefaults>
    <w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US"/></w:rPr></w:rPrDefault>
    <w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
    <w:pPr><w:spacing w:after="60"/></w:pPr><w:rPr><w:b/><w:color w:val="004D43"/><w:sz w:val="36"/><w:szCs w:val="36"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Subtitle"><w:name w:val="Subtitle"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
    <w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:color w:val="1F2933"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
    <w:pPr><w:keepNext/><w:spacing w:before="320" w:after="120"/><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="2" w:color="004D43"/></w:pBdr><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="004D43"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
    <w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="1"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/>
    <w:pPr><w:spacing w:after="60"/><w:ind w:left="720"/><w:contextualSpacing/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="Note"><w:name w:val="Note"/><w:basedOn w:val="Normal"/><w:rPr><w:i/><w:color w:val="4B5563"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Footer"><w:name w:val="footer"/><w:basedOn w:val="Normal"/><w:rPr><w:color w:val="4B5563"/><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style>
  <w:style w:type="table" w:styleId="DetailsTable"><w:name w:val="Details Table"/>
    <w:tblPr><w:tblBorders>
      <w:top w:val="single" w:sz="4" w:color="C7CDD4"/><w:left w:val="single" w:sz="4" w:color="C7CDD4"/>
      <w:bottom w:val="single" w:sz="4" w:color="C7CDD4"/><w:right w:val="single" w:sz="4" w:color="C7CDD4"/>
      <w:insideH w:val="single" w:sz="4" w:color="C7CDD4"/><w:insideV w:val="single" w:sz="4" w:color="C7CDD4"/>
    </w:tblBorders><w:tblCellMar><w:top w:w="60" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="60" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style>
</w:styles>`;

  /* Bullets (numId 1) and numbers (numId 2), three levels each. */
  const NUMBERING = (() => {
    const levels = (format) => [0, 1, 2].map((level) => {
      const bullet = ["•", "o", "▪"][level];
      const text = format === "bullet" ? bullet : `%${level + 1}.`;
      const numFmt = format === "bullet" ? "bullet" : ["decimal", "lowerLetter", "lowerRoman"][level];
      return `<w:lvl w:ilvl="${level}"><w:start w:val="1"/><w:numFmt w:val="${numFmt}"/><w:lvlText w:val="${xml(text)}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (level + 1)}" w:hanging="360"/></w:pPr>${format === "bullet" && level === 1 ? '<w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr>' : ""}</w:lvl>`;
    }).join("");
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:numbering xmlns:w="${W}">
  <w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/>${levels("bullet")}</w:abstractNum>
  <w:abstractNum w:abstractNumId="1"><w:multiLevelType w:val="hybridMultilevel"/>${levels("decimal")}</w:abstractNum>
  <w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>
  <w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num>
</w:numbering>`;
  })();

  function create(options) {
    const settings = options || {};
    const author = xml(settings.author || "SCTCC Syllabus Builder");
    const when = (settings.date || new Date()).toISOString().replace(/\.\d+Z$/, "Z");
    const body = [];
    let revision = 1;
    let numberedLists = 0;   /* each numbered list restarts at 1 */
    const extraNums = [];

    function runs(parts) {
      return (parts || []).map((part) => {
        const props = `${part.bold ? "<w:b/>" : ""}${part.italic ? "<w:i/>" : ""}${part.color ? `<w:color w:val="${part.color}"/>` : ""}`;
        const rPr = props ? `<w:rPr>${props}</w:rPr>` : "";
        const text = xml(part.text || "");
        if (part.del) {
          revision += 1;
          return `<w:del w:id="${revision}" w:author="${author}" w:date="${when}"><w:r>${rPr}<w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`;
        }
        const run = `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r>`;
        if (part.ins) {
          revision += 1;
          return `<w:ins w:id="${revision}" w:author="${author}" w:date="${when}">${run}</w:ins>`;
        }
        return run;
      }).join("");
    }

    /* A paragraph whose whole text is inserted or deleted also marks its paragraph mark. */
    function paragraphMark(mark) {
      if (!mark) return "";
      revision += 1;
      return `<w:rPr><w:${mark} w:id="${revision}" w:author="${author}" w:date="${when}"/></w:rPr>`;
    }

    const api = {
      title(text) { body.push(`<w:p><w:pPr><w:pStyle w:val="Title"/></w:pPr>${runs([{ text }])}</w:p>`); return api; },
      subtitle(text) { body.push(`<w:p><w:pPr><w:pStyle w:val="Subtitle"/></w:pPr>${runs([{ text }])}</w:p>`); return api; },
      heading(text, level) { body.push(`<w:p><w:pPr><w:pStyle w:val="Heading${level === 2 ? 2 : 1}"/></w:pPr>${runs([{ text }])}</w:p>`); return api; },
      note(text) { body.push(`<w:p><w:pPr><w:pStyle w:val="Note"/></w:pPr>${runs([{ text }])}</w:p>`); return api; },
      paragraph(parts, opts) {
        const mark = opts && opts.mark;
        body.push(`<w:p><w:pPr>${paragraphMark(mark)}</w:pPr>${runs(parts)}</w:p>`);
        return api;
      },
      /* opts: { level: 0-2, numbered: bool, newList: bool (restart numbering), mark: "ins" | "del" } */
      listItem(parts, opts) {
        const settingsForItem = opts || {};
        let numId = settingsForItem.numbered ? 2 : 1;
        if (settingsForItem.numbered && settingsForItem.newList) {
          numberedLists += 1;
          numId = 100 + numberedLists;
          extraNums.push(numId);
        } else if (settingsForItem.numbered && numberedLists) {
          numId = 100 + numberedLists;
        }
        const level = Math.max(0, Math.min(2, settingsForItem.level || 0));
        body.push(`<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr>${paragraphMark(settingsForItem.mark)}</w:pPr>${runs(parts)}</w:p>`);
        return api;
      },
      /* rows: [[label, value]]; a value may be a string or a list of run parts */
      table(rows) {
        const cell = (content, width, shade) => `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${shade ? '<w:shd w:val="clear" w:color="auto" w:fill="F3F4F6"/>' : ""}</w:tcPr><w:p><w:pPr><w:spacing w:after="0"/></w:pPr>${runs(Array.isArray(content) ? content : [{ text: content, bold: shade }])}</w:p></w:tc>`;
        body.push(`<w:tbl><w:tblPr><w:tblStyle w:val="DetailsTable"/><w:tblW w:w="9360" w:type="dxa"/><w:tblLook w:val="0080" w:firstColumn="1"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="6360"/></w:tblGrid>${rows.map(([label, value]) => `<w:tr><w:trPr><w:cantSplit/></w:trPr>${cell(label, 3000, true)}${cell(value, 6360, false)}</w:tr>`).join("")}</w:tbl>`);
        body.push("<w:p/>");
        return api;
      },
      toBlob() {
        const footer = settings.footer
          ? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="${W}"><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr>${runs([{ text: settings.footer }])}<w:r><w:rPr><w:color w:val="4B5563"/><w:sz w:val="18"/></w:rPr><w:t xml:space="preserve">   Page </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:ftr>`
          : "";
        const numbering = NUMBERING.replace("</w:numbering>",
          `${extraNums.map((id) => `<w:num w:numId="${id}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`).join("")}</w:numbering>`);
        const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<w:body>${body.join("\n")}
<w:sectPr>${footer ? '<w:footerReference w:type="default" r:id="rIdFooter"/>' : ""}<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="540" w:gutter="0"/></w:sectPr>
</w:body>
</w:document>`;
        const files = [
          { name: "[Content_Types].xml", text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>
  ${footer ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : ""}
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>` },
          { name: "_rels/.rels", text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
</Relationships>` },
          { name: "word/_rels/document.xml.rels", text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
  <Relationship Id="rIdNumbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>
  ${footer ? '<Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>' : ""}
</Relationships>` },
          { name: "docProps/core.xml", text: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>${xml(settings.title || "")}</dc:title>
  <dc:creator>${author}</dc:creator>
  <dc:language>en-US</dc:language>
  <dcterms:created xsi:type="dcterms:W3CDTF">${when}</dcterms:created>
</cp:coreProperties>` },
          { name: "word/document.xml", text: document },
          { name: "word/styles.xml", text: STYLES },
          { name: "word/numbering.xml", text: numbering }
        ];
        if (footer) files.push({ name: "word/footer1.xml", text: footer });
        return new Blob([zip(files)], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
      }
    };
    return api;
  }

  window.SCTCC = window.SCTCC || {};
  window.SCTCC.docx = Object.freeze({ create, zip, crc32 });
})();
