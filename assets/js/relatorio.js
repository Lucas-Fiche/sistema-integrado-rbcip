/* =============================================================
   Relatório de gastos (PDF ou Word) — painel de Acompanhamento
   -------------------------------------------------------------
   O painel monta o "modelo" (números já calculados sobre o recorte
   dos filtros, só com solicitações pagas). Aqui só se desenha:
   - PDF com jsPDF + AutoTable
   - Word (.docx) com a biblioteca docx
   As bibliotecas ficam em assets/vendor e só são baixadas quando
   alguém gera um relatório, para não pesar no painel.

   Os gráficos são desenhados num <canvas> e entram como imagem PNG
   nos dois formatos (mesmo desenho no PDF e no Word).
   ============================================================= */
(function () {
  "use strict";

  const VENDOR = "../assets/vendor/";
  const LOGO = "../assets/img/logo.png";        // branca, para fundo escuro (1080×362)
  const COR = {
    marca: "#004e6b", marca2: "#2f166e", indigo: "#30256a", texto: "#1c2530",
    suave: "#5c6b78", linha: "#e3e8ee", fundo: "#f4f8fa", serie: "#1a6da3",
  };

  /* ---------- utilidades ---------- */
  const carregados = new Map();
  function script(src) {
    if (!carregados.has(src)) {
      carregados.set(src, new Promise((ok, falha) => {
        const s = document.createElement("script");
        s.src = src;
        s.onload = ok;
        s.onerror = () => { carregados.delete(src); falha(new Error("Não foi possível carregar " + src)); };
        document.head.append(s);
      }));
    }
    return carregados.get(src);
  }
  const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const misturar = (a, b, t) => { const x = hexRgb(a), y = hexRgb(b); return x.map((v, i) => Math.round(v + (y[i] - v) * t)); };
  const brl = (cent) => (cent / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const inteiro = (n) => Number(n || 0).toLocaleString("pt-BR");
  const pct = (x) => (x * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + "%";
  // Rótulos curtos do gráfico, num estilo só por gráfico (decidido pelo maior
  // valor): tudo em "mil" (R$ 8,3 mil) ou tudo por extenso (R$ 8.309)
  function formatoCurto(maxCent) {
    const emMil = maxCent / 100 >= 1e4;
    return (cent) => {
      const v = cent / 100;
      if (!v) return "R$ 0";
      return emMil
        ? "R$ " + (v / 1e3).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + " mil"
        : "R$ " + v.toLocaleString("pt-BR", { maximumFractionDigits: 0 });
    };
  }
  function baixar(blob, nome) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = nome;
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }
  async function logoPng() {
    const r = await fetch(LOGO);
    if (!r.ok) return null;
    const bytes = new Uint8Array(await r.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return { bytes, dataUrl: "data:image/png;base64," + btoa(bin) };
  }
  function dataUrlParaBytes(u) {
    const bin = atob(u.split(",")[1]);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  /* ---------- gráficos (canvas → PNG) ---------- */
  const FONTE = '"Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
  function escala(max) {
    if (max <= 0) return { topo: 1, passo: 1 };
    const bruto = max / 4, p = Math.pow(10, Math.floor(Math.log10(bruto)));
    const passo = [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= bruto);
    return { topo: Math.ceil(max / passo) * passo, passo };
  }
  // Colunas: valor pago por período (uma série só, sem legenda)
  function graficoEvolucao(linhas) {
    const W = 1600, H = 640, mE = 130, mD = 30, mT = 50, mB = 80;
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, W, H);
    const max = Math.max(...linhas.map((l) => l.cent), 0);
    const { topo, passo } = escala(max);
    const brlCurto = formatoCurto(topo);
    const y = (v) => mT + (H - mT - mB) * (1 - v / topo);
    g.font = `26px ${FONTE}`; g.textBaseline = "middle";
    for (let v = 0; v <= topo + 1e-6; v += passo) {
      g.strokeStyle = v === 0 ? "#c9d3dd" : "#eef1f4"; g.lineWidth = 2;
      g.beginPath(); g.moveTo(mE, y(v)); g.lineTo(W - mD, y(v)); g.stroke();
      g.fillStyle = COR.suave; g.textAlign = "right";
      g.fillText(brlCurto(v), mE - 14, y(v));
    }
    const n = linhas.length, banda = (W - mE - mD) / Math.max(n, 1);
    const larg = Math.min(banda * 0.62, 90);
    const cabeRotulo = n <= 14;
    const pular = Math.ceil(n / 14);
    linhas.forEach((l, i) => {
      const x = mE + banda * i + (banda - larg) / 2;
      if (l.cent > 0) {
        const yt = y(l.cent), h = y(0) - yt, r = Math.min(8, h / 2, larg / 2);
        g.fillStyle = COR.serie;
        g.beginPath();
        g.moveTo(x, y(0)); g.lineTo(x, yt + r); g.quadraticCurveTo(x, yt, x + r, yt);
        g.lineTo(x + larg - r, yt); g.quadraticCurveTo(x + larg, yt, x + larg, yt + r); g.lineTo(x + larg, y(0));
        g.closePath(); g.fill();
        if (cabeRotulo) {
          g.fillStyle = COR.texto; g.textAlign = "center"; g.font = `bold 24px ${FONTE}`;
          g.fillText(brlCurto(l.cent), x + larg / 2, yt - 20);
        }
      }
      if (i % pular === 0) {
        g.fillStyle = COR.suave; g.textAlign = "center"; g.font = `26px ${FONTE}`;
        g.fillText(l.rotulo, x + larg / 2, H - mB + 36);
      }
    });
    return c.toDataURL("image/png");
  }
  // Barras horizontais: valor pago por formulário, cada um com a sua cor
  function graficoFormularios(itens) {
    const W = 1600, linha = 92, mT = 20, H = mT * 2 + linha * itens.length;
    const c = document.createElement("canvas"); c.width = W; c.height = H;
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, W, H);
    const nomeW = 470, valorW = 380, trilho = W - nomeW - valorW - 40;
    const max = Math.max(...itens.map((i) => i.cent), 1);
    g.textBaseline = "middle";
    itens.forEach((it, i) => {
      const cy = mT + linha * i + linha / 2;
      g.fillStyle = COR.texto; g.textAlign = "left"; g.font = `28px ${FONTE}`;
      g.fillText(it.nome, 0, cy);
      const w = Math.max(4, (it.cent / max) * trilho), h = 30, x = nomeW, yb = cy - h / 2, r = Math.min(8, w / 2);
      g.fillStyle = it.cor;
      g.beginPath();
      g.moveTo(x, yb); g.lineTo(x + w - r, yb); g.quadraticCurveTo(x + w, yb, x + w, yb + r);
      g.lineTo(x + w, yb + h - r); g.quadraticCurveTo(x + w, yb + h, x + w - r, yb + h); g.lineTo(x, yb + h);
      g.closePath(); g.fill();
      g.fillStyle = COR.texto; g.textAlign = "right"; g.font = `bold 28px ${FONTE}`;
      g.fillText(`${brl(it.cent)}  ·  ${pct(it.pct)}`, W, cy);
    });
    return { url: c.toDataURL("image/png"), proporcao: H / W };
  }

  /* ---------- tabelas (mesmos dados nos dois formatos) ---------- */
  function tabelasDo(m) {
    const per = m.evolucao;
    return {
      periodos: {
        cab: [per.rotuloPeriodo, "Solicitações pagas", "Valor pago", "% do total"],
        linhas: per.linhas.map((l) => [l.titulo, inteiro(l.qtd), brl(l.cent), m.kpis.totalCent ? pct(l.cent / m.kpis.totalCent) : "—"]),
        rodape: [["Total", inteiro(m.kpis.qtd), brl(m.kpis.totalCent), "100%"]],
        num: [1, 2, 3],
      },
      formularios: {
        cab: ["Formulário", "Solicitações pagas", "Valor pago", "% do total"],
        linhas: m.formularios.map((f) => [f.nome, inteiro(f.qtd), brl(f.cent), pct(f.pct)]),
        rodape: [["Total", inteiro(m.kpis.qtd), brl(m.kpis.totalCent), "100%"]],
        num: [1, 2, 3],
      },
      beneficiarios: {
        cab: ["#", "Beneficiário", "CPF", "Solicitações pagas", "Valor pago"],
        linhas: m.beneficiarios.top.map((b, i) => [String(i + 1), b.nome, b.cpf, inteiro(b.qtd), brl(b.cent)]),
        rodape: [
          ...(m.beneficiarios.outros ? [["", `Outros ${inteiro(m.beneficiarios.outros.n)} beneficiários`, "", inteiro(m.beneficiarios.outros.qtd), brl(m.beneficiarios.outros.cent)]] : []),
          ["", "Total", "", inteiro(m.kpis.qtd), brl(m.kpis.totalCent)],
        ],
        num: [3, 4],
      },
    };
  }

  /* =============================================================
     PDF
     ============================================================= */
  async function gerarPdf(m) {
    await script(VENDOR + "jspdf/jspdf.umd.min.js");
    await script(VENDOR + "jspdf/jspdf.plugin.autotable.min.js");
    const { jsPDF } = window.jspdf;
    const autoTable = window.autoTable;
    const doc = new jsPDF({ unit: "mm", format: "a4" });
    const PW = 210, PH = 297, ML = 16, MR = 16, LW = PW - ML - MR;
    const logo = await logoPng().catch(() => null);
    const t = tabelasDo(m);

    // Faixa da marca: degradê em tiras (#004e6b → #2f166e), logo e sistema
    const faixa = 30;
    for (let i = 0; i < 70; i++) {
      doc.setFillColor(...misturar(COR.marca, COR.marca2, i / 69));
      doc.rect((PW / 70) * i, 0, PW / 70 + 0.3, faixa, "F");
    }
    if (logo) doc.addImage(logo.dataUrl, "PNG", ML, 7.5, 15 * (1080 / 362), 15);
    else { doc.setTextColor(255); doc.setFont("helvetica", "bold"); doc.setFontSize(18); doc.text("RBCIP", ML, 18); }
    doc.setTextColor(255); doc.setFont("helvetica", "bold"); doc.setFontSize(11);
    doc.text("Sistema de Solicitações", PW - MR, 14, { align: "right" });
    doc.setFont("helvetica", "normal"); doc.setFontSize(9);
    doc.text("Relatório de gastos", PW - MR, 19.5, { align: "right" });

    let y = faixa + 12;
    doc.setTextColor(...hexRgb(COR.indigo)); doc.setFont("helvetica", "bold"); doc.setFontSize(20);
    doc.text("Relatório de gastos", ML, y);
    y += 8;
    doc.setTextColor(...hexRgb(COR.texto)); doc.setFontSize(13);
    doc.text(m.escopo, ML, y);
    y += 6;
    doc.setFont("helvetica", "normal"); doc.setFontSize(10); doc.setTextColor(...hexRgb(COR.suave));
    doc.text(`${m.periodo}  ·  Gerado em ${m.geradoEm}${m.geradoPor ? " por " + m.geradoPor : ""}`, ML, y);
    y += 6;

    // Filtros usados
    autoTable(doc, {
      startY: y, margin: { left: ML, right: MR }, theme: "plain",
      body: m.filtros, styles: { fontSize: 9, cellPadding: { top: 1.2, bottom: 1.2, left: 0, right: 2 }, textColor: hexRgb(COR.texto) },
      columnStyles: { 0: { cellWidth: 32, textColor: hexRgb(COR.suave) } },
    });
    y = doc.lastAutoTable.finalY + 4;
    if (m.notas.length) {
      doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(...hexRgb(COR.suave));
      for (const n of m.notas) {
        const l = doc.splitTextToSize("• " + n, LW);
        doc.text(l, ML, y); y += l.length * 3.6;
      }
    }
    y += 5;

    // Indicadores
    const kp = [
      ["Valor total pago", brl(m.kpis.totalCent), true],
      ["Solicitações pagas", inteiro(m.kpis.qtd)],
      ["Ticket médio", brl(m.kpis.ticketCent)],
      ["Beneficiários", inteiro(m.kpis.beneficiarios)],
    ];
    const gap = 3, larguras = [LW * 0.34, LW * 0.22, LW * 0.22, LW * 0.22].map((w) => w - gap * 3 / 4);
    let x = ML;
    kp.forEach(([rot, val, heroi], i) => {
      const w = larguras[i];
      doc.setFillColor(...hexRgb(heroi ? "#eaf2f7" : COR.fundo)); doc.setDrawColor(...hexRgb(COR.linha));
      doc.roundedRect(x, y, w, 22, 2.5, 2.5, "FD");
      doc.setFont("helvetica", "normal"); doc.setFontSize(8.5); doc.setTextColor(...hexRgb(COR.suave));
      doc.text(rot, x + 4, y + 7);
      doc.setFont("helvetica", "bold"); doc.setFontSize(heroi ? 15 : 13); doc.setTextColor(...hexRgb(heroi ? COR.marca : COR.indigo));
      doc.text(val, x + 4, y + 16.5);
      x += w + gap;
    });
    y += 22 + 10;

    // "reservar": altura que precisa caber junto com o título (gráfico ou
    // tabela curta), para não deixar título sozinho no pé da página nem
    // partir uma tabela pequena em duas páginas.
    const LIMITE = PH - 18;
    const titulo = (txt, sub, reservar = 0) => {
      const alto = 10 + (sub ? 4 : 0) + Math.min(reservar, LIMITE - 40);
      if (y + alto > LIMITE) { doc.addPage(); y = 20; }
      doc.setFont("helvetica", "bold"); doc.setFontSize(13); doc.setTextColor(...hexRgb(COR.indigo));
      doc.text(txt, ML, y);
      y += 5;
      if (sub) { doc.setFont("helvetica", "normal"); doc.setFontSize(9); doc.setTextColor(...hexRgb(COR.suave)); doc.text(sub, ML, y); y += 4; }
      y += 1;
    };
    const altoTabela = (tb) => 8 + (tb.linhas.length + tb.rodape.length) * 7.2;
    const imagem = (url, proporcao) => {
      const h = LW * proporcao;
      if (y + h > LIMITE) { doc.addPage(); y = 20; }
      doc.addImage(url, "PNG", ML, y, LW, h);
      y += h + 4;
    };
    const tabela = (tb, larg) => {
      autoTable(doc, {
        startY: y, margin: { left: ML, right: MR, bottom: 18 },
        head: [tb.cab], body: tb.linhas, foot: tb.rodape, showFoot: "lastPage",
        theme: "plain",
        styles: { fontSize: 9, cellPadding: 2, textColor: hexRgb(COR.texto), lineColor: hexRgb(COR.linha), lineWidth: { bottom: 0.2 } },
        headStyles: { fontStyle: "bold", textColor: hexRgb(COR.suave), fillColor: hexRgb("#f8fafc"), fontSize: 8 },
        footStyles: { fontStyle: "bold", textColor: hexRgb(COR.texto), fillColor: hexRgb("#eef3f7") },
        columnStyles: Object.fromEntries([...tb.num.map((i) => [i, { halign: "right" }]), ...Object.entries(larg || {})]),
        didParseCell: (d) => { if (tb.num.includes(d.column.index)) d.cell.styles.halign = "right"; },
      });
      y = doc.lastAutoTable.finalY + 10;
    };

    const unidade = { "mês": "mês", semana: "semana", dia: "dia" }[m.evolucao.tipo];
    titulo("Evolução dos valores pagos", `Valor pago por ${unidade}, pela data de envio da solicitação`, LW * 640 / 1600);
    imagem(graficoEvolucao(m.evolucao.linhas), 640 / 1600);
    titulo(`Solicitações pagas por ${unidade}`, null, altoTabela(t.periodos));
    tabela(t.periodos);

    const gf = graficoFormularios(m.formularios);
    titulo("Divisão por formulário", "Valor pago e participação no total", LW * gf.proporcao + altoTabela(t.formularios));
    imagem(gf.url, gf.proporcao);
    tabela(t.formularios);

    titulo("Maiores beneficiários", m.beneficiarios.outros
      ? `Os ${m.beneficiarios.top.length} que mais receberam, entre ${inteiro(m.beneficiarios.n)} beneficiários · CPF parcialmente oculto`
      : "Valor pago por beneficiário · CPF parcialmente oculto", altoTabela(t.beneficiarios));
    tabela(t.beneficiarios, { 0: { cellWidth: 8, textColor: hexRgb(COR.suave) }, 2: { cellWidth: 30 } });

    // Rodapé em todas as páginas
    const total = doc.getNumberOfPages();
    for (let p = 1; p <= total; p++) {
      doc.setPage(p);
      doc.setDrawColor(...hexRgb(COR.linha)); doc.line(ML, PH - 12, PW - MR, PH - 12);
      doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(...hexRgb(COR.suave));
      doc.text(`RBCIP — Sistema de Solicitações · Relatório de gastos · ${m.escopo}`, ML, PH - 7);
      doc.text(`Página ${p} de ${total}`, PW - MR, PH - 7, { align: "right" });
    }
    return doc.output("blob");
  }

  /* =============================================================
     Word (.docx)
     ============================================================= */
  async function gerarDocx(m) {
    await script(VENDOR + "docx/docx.min.js");
    const D = window.docx;
    const t = tabelasDo(m);
    const logo = await logoPng().catch(() => null);
    const hex = (h) => h.replace("#", "").toUpperCase();
    const semBorda = { top: { style: D.BorderStyle.NONE, size: 0, color: "FFFFFF" }, bottom: { style: D.BorderStyle.NONE, size: 0, color: "FFFFFF" },
      left: { style: D.BorderStyle.NONE, size: 0, color: "FFFFFF" }, right: { style: D.BorderStyle.NONE, size: 0, color: "FFFFFF" } };
    const fio = { style: D.BorderStyle.SINGLE, size: 4, color: hex(COR.linha) };
    const txt = (text, o = {}) => new D.TextRun({ text, font: "Calibri", size: o.size || 20, bold: o.bold, color: hex(o.cor || COR.texto) });
    const par = (runs, o = {}) => new D.Paragraph({ children: [].concat(runs), alignment: o.align, spacing: { before: o.antes || 0, after: o.depois ?? 80 } });
    const titulo = (text, sub) => [
      par(txt(text, { size: 28, bold: true, cor: COR.indigo }), { antes: 320, depois: sub ? 40 : 120 }),
      ...(sub ? [par(txt(sub, { size: 18, cor: COR.suave }), { depois: 120 })] : []),
    ];
    const LARG = 9638; // largura útil de A4 com margens de 2 cm, em twips

    // Faixa da marca: célula escura com o logo branco
    const faixa = new D.Table({
      width: { size: LARG, type: D.WidthType.DXA }, columnWidths: [LARG * 0.6, LARG * 0.4],
      borders: { ...semBorda, insideHorizontal: semBorda.top, insideVertical: semBorda.top },
      rows: [new D.TableRow({ children: [
        new D.TableCell({
          shading: { type: D.ShadingType.CLEAR, fill: hex(COR.marca), color: "auto" }, borders: semBorda,
          margins: { top: 200, bottom: 200, left: 240, right: 120 }, verticalAlign: D.VerticalAlign.CENTER,
          children: [logo
            ? new D.Paragraph({ children: [new D.ImageRun({ type: "png", data: logo.bytes, transformation: { width: 167, height: 56 } })] })
            : par(txt("RBCIP", { size: 32, bold: true, cor: "#ffffff" }))],
        }),
        new D.TableCell({
          shading: { type: D.ShadingType.CLEAR, fill: hex(COR.marca2), color: "auto" }, borders: semBorda,
          margins: { top: 200, bottom: 200, left: 120, right: 240 }, verticalAlign: D.VerticalAlign.CENTER,
          children: [
            par(txt("Sistema de Solicitações", { size: 22, bold: true, cor: "#ffffff" }), { align: D.AlignmentType.RIGHT, depois: 0 }),
            par(txt("Relatório de gastos", { size: 18, cor: "#dfe8ef" }), { align: D.AlignmentType.RIGHT, depois: 0 }),
          ],
        }),
      ] })],
    });

    const celula = (texto, o = {}) => new D.TableCell({
      borders: { top: o.topo || { style: D.BorderStyle.NONE, size: 0, color: "FFFFFF" }, bottom: fio, left: semBorda.left, right: semBorda.right },
      shading: o.fundo ? { type: D.ShadingType.CLEAR, fill: hex(o.fundo), color: "auto" } : undefined,
      margins: { top: 60, bottom: 60, left: 100, right: 100 },
      children: [new D.Paragraph({ alignment: o.direita ? D.AlignmentType.RIGHT : D.AlignmentType.LEFT,
        children: [txt(texto, { size: o.size || 18, bold: o.negrito, cor: o.cor })] })],
    });
    const tabela = (tb, pesos) => {
      const soma = pesos.reduce((a, b) => a + b, 0);
      const cw = pesos.map((p) => Math.round((LARG * p) / soma));
      const linha = (cells, o) => new D.TableRow({ tableHeader: o.cab, children: cells.map((c, i) => celula(c, { ...o, direita: tb.num.includes(i) })) });
      return new D.Table({
        width: { size: LARG, type: D.WidthType.DXA }, columnWidths: cw,
        rows: [
          linha(tb.cab, { cab: true, negrito: true, cor: COR.suave, fundo: "#f8fafc", size: 16 }),
          ...tb.linhas.map((l) => linha(l, {})),
          ...tb.rodape.map((l, i) => linha(l, { negrito: i === tb.rodape.length - 1, fundo: "#eef3f7",
            cor: i === tb.rodape.length - 1 ? COR.texto : COR.suave })),
        ],
      });
    };
    const imagem = (url, proporcao) => new D.Paragraph({ spacing: { after: 120 }, children: [
      new D.ImageRun({ type: "png", data: dataUrlParaBytes(url), transformation: { width: 640, height: Math.round(640 * proporcao) } }),
    ] });

    // Indicadores: 4 células lado a lado
    const kp = [["Valor total pago", brl(m.kpis.totalCent)], ["Solicitações pagas", inteiro(m.kpis.qtd)],
      ["Ticket médio", brl(m.kpis.ticketCent)], ["Beneficiários", inteiro(m.kpis.beneficiarios)]];
    const kpPesos = [34, 22, 22, 22];
    const indicadores = new D.Table({
      width: { size: LARG, type: D.WidthType.DXA }, columnWidths: kpPesos.map((p) => Math.round(LARG * p / 100)),
      rows: [new D.TableRow({ children: kp.map(([r, v], i) => new D.TableCell({
        shading: { type: D.ShadingType.CLEAR, fill: i === 0 ? "EAF2F7" : hex(COR.fundo), color: "auto" },
        borders: { top: { style: D.BorderStyle.SINGLE, size: 12, color: "FFFFFF" }, bottom: { style: D.BorderStyle.SINGLE, size: 12, color: "FFFFFF" },
          left: { style: D.BorderStyle.SINGLE, size: 12, color: "FFFFFF" }, right: { style: D.BorderStyle.SINGLE, size: 12, color: "FFFFFF" } },
        margins: { top: 140, bottom: 140, left: 160, right: 160 },
        children: [par(txt(r, { size: 16, cor: COR.suave }), { depois: 40 }),
          par(txt(v, { size: i === 0 ? 30 : 26, bold: true, cor: i === 0 ? COR.marca : COR.indigo }), { depois: 0 })],
      })) })],
    });

    const unidade = { "mês": "mês", semana: "semana", dia: "dia" }[m.evolucao.tipo];
    const gf = graficoFormularios(m.formularios);
    const filtros = new D.Table({
      width: { size: LARG, type: D.WidthType.DXA }, columnWidths: [Math.round(LARG * 0.22), Math.round(LARG * 0.78)],
      borders: { ...semBorda, insideHorizontal: semBorda.top, insideVertical: semBorda.top },
      rows: m.filtros.map(([k, v]) => new D.TableRow({ children: [
        new D.TableCell({ borders: semBorda, children: [par(txt(k, { size: 18, cor: COR.suave }), { depois: 20 })] }),
        new D.TableCell({ borders: semBorda, children: [par(txt(v, { size: 18 }), { depois: 20 })] }),
      ] })),
    });

    const corpo = [
      faixa,
      par(txt("Relatório de gastos", { size: 40, bold: true, cor: COR.indigo }), { antes: 280, depois: 60 }),
      par(txt(m.escopo, { size: 26, bold: true }), { depois: 40 }),
      par(txt(`${m.periodo}  ·  Gerado em ${m.geradoEm}${m.geradoPor ? " por " + m.geradoPor : ""}`, { size: 18, cor: COR.suave }), { depois: 160 }),
      filtros,
      ...m.notas.map((n) => par(txt("• " + n, { size: 16, cor: COR.suave }), { depois: 20 })),
      par(txt(""), { depois: 120 }),
      indicadores,
      ...titulo("Evolução dos valores pagos", `Valor pago por ${unidade}, pela data de envio da solicitação`),
      imagem(graficoEvolucao(m.evolucao.linhas), 640 / 1600),
      ...titulo(`Solicitações pagas por ${unidade}`),
      tabela(t.periodos, [40, 20, 22, 18]),
      ...titulo("Divisão por formulário", "Valor pago e participação no total"),
      imagem(gf.url, gf.proporcao),
      tabela(t.formularios, [40, 20, 22, 18]),
      ...titulo("Maiores beneficiários", m.beneficiarios.outros
        ? `Os ${m.beneficiarios.top.length} que mais receberam, entre ${inteiro(m.beneficiarios.n)} beneficiários · CPF parcialmente oculto`
        : "Valor pago por beneficiário · CPF parcialmente oculto"),
      tabela(t.beneficiarios, [5, 43, 19, 15, 18]),
    ];

    const documento = new D.Document({
      creator: "Sistema de Solicitações - RBCIP",
      title: `Relatório de gastos — ${m.escopo}`,
      styles: { default: { document: { run: { font: "Calibri", size: 20 } } } },
      sections: [{
        properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 1134, bottom: 1134, left: 1134, right: 1134 } } },
        footers: { default: new D.Footer({ children: [new D.Paragraph({
          tabStops: [{ type: D.TabStopType.RIGHT, position: LARG }],
          children: [
            txt(`RBCIP — Relatório de gastos · ${m.escopo}`, { size: 16, cor: COR.suave }),
            new D.TextRun({ children: ["\tPágina ", D.PageNumber.CURRENT, " de ", D.PageNumber.TOTAL_PAGES], font: "Calibri", size: 16, color: hex(COR.suave) }),
          ],
        })] }) },
        children: corpo,
      }],
    });
    return D.Packer.toBlob(documento);
  }

  /* =============================================================
     Janela "Gerar relatório"
     ============================================================= */
  function el(tag, attrs, ...filhos) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (const f of filhos.flat(Infinity)) if (f != null && f !== false) e.append(f instanceof Node ? f : document.createTextNode(String(f)));
    return e;
  }

  let aberto = null;
  function fechar() {
    if (!aberto) return;
    aberto.fundo.remove();
    document.removeEventListener("keydown", aberto.tecla);
    if (aberto.foco && aberto.foco.focus) aberto.foco.focus();
    aberto = null;
  }

  // obterModelo: função do painel que calcula o relatório com os filtros atuais
  function abrir(obterModelo) {
    fechar();
    const m = obterModelo();
    const msg = el("p", { class: "rel-msg", role: "status", hidden: true });
    const opcao = (valor, nome, desc, marcado) => el("label", { class: "rel-formato" },
      el("input", { type: "radio", name: "rel-formato", value: valor, checked: marcado }),
      el("span", {}, el("b", {}, nome), el("small", {}, desc)));
    const gerar = el("button", { type: "button", class: "btn btn-primary", disabled: !m.kpis.qtd }, "Gerar e baixar");
    const cancelar = el("button", { type: "button", class: "btn btn-secondary", onclick: fechar }, "Cancelar");
    const caixa = el("div", { class: "modal rel-modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "rel-titulo" },
      el("div", { class: "modal-head" },
        el("h2", { id: "rel-titulo" }, "Gerar relatório de gastos"),
        el("button", { type: "button", class: "modal-fechar", "aria-label": "Fechar", onclick: fechar }, "×")),
      el("div", { class: "modal-body" },
        el("p", { class: "rel-intro" }, "O relatório usa os filtros atuais do painel e considera ", el("b", {}, "só as solicitações pagas"), "."),
        el("dl", { class: "rel-recorte" }, m.filtros.map(([k, v]) => [el("dt", {}, k), el("dd", {}, v)])),
        m.kpis.qtd
          ? el("p", { class: "rel-resumo" }, el("b", {}, brl(m.kpis.totalCent)), ` pagos em ${inteiro(m.kpis.qtd)} ${m.kpis.qtd === 1 ? "solicitação" : "solicitações"}`)
          : el("p", { class: "rel-resumo rel-resumo--vazio" }, "Não há solicitações pagas neste recorte. Ajuste os filtros para gerar o relatório."),
        m.avisoSituacao ? el("p", { class: "rel-aviso" }, m.avisoSituacao) : null,
        el("fieldset", { class: "rel-formatos" }, el("legend", {}, "Formato"),
          opcao("pdf", "PDF", "Para enviar ou imprimir", true),
          opcao("docx", "Word (.docx)", "Para editar ou complementar", false)),
        msg),
      el("div", { class: "modal-foot rel-foot" }, cancelar, gerar));
    const fundo = el("div", { class: "modal-bg aberto rel-fundo", onclick: (e) => { if (e.target === fundo) fechar(); } }, caixa);
    const tecla = (e) => { if (e.key === "Escape") fechar(); };
    aberto = { fundo, tecla, foco: document.activeElement };
    document.body.append(fundo);
    document.addEventListener("keydown", tecla);
    setTimeout(() => (m.kpis.qtd ? gerar : cancelar).focus(), 30);

    gerar.addEventListener("click", async () => {
      const formato = caixa.querySelector('input[name="rel-formato"]:checked').value;
      gerar.disabled = true; gerar.textContent = "Gerando…";
      msg.hidden = true; msg.className = "rel-msg";
      try {
        const blob = formato === "pdf" ? await gerarPdf(m) : await gerarDocx(m);
        baixar(blob, `${m.arquivo}.${formato}`);
        msg.textContent = `Relatório gerado: ${m.arquivo}.${formato}`;
        msg.className = "rel-msg rel-msg--ok"; msg.hidden = false;
      } catch (e) {
        console.error("relatório:", e);
        msg.textContent = "Não foi possível gerar o relatório. Tente de novo; se persistir, avise o suporte.";
        msg.className = "rel-msg rel-msg--erro"; msg.hidden = false;
      } finally {
        gerar.disabled = false; gerar.textContent = "Gerar e baixar";
      }
    });
  }

  window.rbcipRelatorio = { abrir, gerarPdf, gerarDocx };
})();
