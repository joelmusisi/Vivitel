import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import type { FuelChangePoint } from "./fuelTrendStabilizer";
import { loadExportLogo } from "./exportBranding";
import { REPORT_LOGO_ASPECT } from "./brandLogo";
import { createReportPlaces } from "./reportPlaceLookup";

export type FuelReportPdfInput = {
  assetLabel: string;
  fromLabel: string;
  toLabel: string;
  generatedLabel: string;
  /** Summary cards, left to right: [label, value]. */
  kpis: Array<[string, string]>;
  /** The fuel chart as drawn in the popup. */
  chartSvg: SVGSVGElement | null;
  drains: FuelChangePoint[];
  refills: FuelChangePoint[];
  formatWhen: (ms: number) => string;
};

const safeFilenamePart = (value: string): string =>
  value.replace(/[^\w.-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "") || "asset";

const tableEndY = (doc: jsPDF, fallback: number): number => {
  const last = (doc as jsPDF & { lastAutoTable?: { finalY?: number } }).lastAutoTable;
  return typeof last?.finalY === "number" ? last.finalY + 8 : fallback;
};

/** Rasterise the chart SVG to a JPEG data URL at twice its drawn size. */
const svgToImage = async (svg: SVGSVGElement): Promise<{ dataUrl: string; aspect: number } | null> => {
  const viewBox = svg.viewBox.baseVal;
  const width = viewBox?.width || svg.clientWidth || 960;
  const height = viewBox?.height || svg.clientHeight || 400;
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  clone.style.fontFamily = "Helvetica, Arial, sans-serif";
  const markup = new XMLSerializer().serializeToString(clone);
  const url = URL.createObjectURL(new Blob([markup], { type: "image/svg+xml;charset=utf-8" }));
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Chart image could not be drawn."));
      img.src = url;
    });
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return { dataUrl: canvas.toDataURL("image/jpeg", 0.92), aspect: width / height };
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
};

/** Download the whole fuel report popup (header, summary, chart, drains, refills) as a PDF. */
export async function downloadFuelReportPdf(input: FuelReportPdfInput): Promise<void> {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4", compress: true });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 14;
  const contentWidth = pageWidth - margin * 2;
  let y = 18;

  const [logo, chart] = await Promise.all([
    loadExportLogo(),
    input.chartSvg ? svgToImage(input.chartSvg) : Promise.resolve(null)
  ]);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(22);
  doc.setTextColor(47, 109, 181);
  doc.text("Sensor / Fuel / Temperature", margin, y);
  if (logo) {
    const logoHeight = 14;
    const logoWidth = logoHeight * REPORT_LOGO_ASPECT;
    doc.addImage(logo, "PNG", pageWidth - margin - logoWidth, y - 10, logoWidth, logoHeight, undefined, "FAST");
  }
  y += 10;

  doc.setFontSize(10);
  doc.setTextColor(100, 116, 139);
  doc.text("Assets", margin, y);
  doc.setTextColor(15, 23, 42);
  doc.text(input.assetLabel, margin + 28, y);
  y += 7;
  doc.setTextColor(100, 116, 139);
  doc.text("From", margin, y);
  doc.text("To", margin + 95, y);
  doc.setTextColor(15, 23, 42);
  doc.text(input.fromLabel, margin + 28, y);
  doc.text(input.toLabel, margin + 110, y);
  doc.setFontSize(9);
  doc.setTextColor(100, 116, 139);
  doc.text(`Generated on   ${input.generatedLabel}`, pageWidth - margin, y, { align: "right" });
  y += 5;
  doc.setDrawColor(199, 205, 212);
  doc.setLineWidth(0.5);
  doc.line(margin, y, pageWidth - margin, y);
  y += 4;

  // Summary cards in one row.
  const cardWidth = contentWidth / Math.max(1, input.kpis.length);
  input.kpis.forEach(([label, value], index) => {
    const center = margin + cardWidth * index + cardWidth / 2;
    doc.setFontSize(12);
    doc.setTextColor(15, 23, 42);
    doc.text(value, center, y + 6, { align: "center" });
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(label, center, y + 11, { align: "center" });
  });
  y += 15;
  doc.setDrawColor(226, 232, 240);
  doc.setLineWidth(0.3);
  doc.line(margin, y, pageWidth - margin, y);
  y += 4;

  if (chart) {
    const chartHeight = Math.min(contentWidth / chart.aspect, pageHeight - y - margin);
    const chartWidth = chartHeight * chart.aspect;
    doc.addImage(chart.dataUrl, "JPEG", margin + (contentWidth - chartWidth) / 2, y, chartWidth, chartHeight);
    y += chartHeight + 6;
  }

  // Place names for every refill/drain, never bare coordinates.
  const places = createReportPlaces();
  const placeLabels = new Map<FuelChangePoint, string>();
  await Promise.all([...input.drains, ...input.refills].map(async (event) => {
    const label = await places.resolve(event.locationName, event.lat, event.lng);
    placeLabels.set(event, label === "—" ? "Location unavailable" : label);
  }));

  const eventTable = (title: string, events: FuelChangePoint[], amountLabel: string, empty: string) => {
    if (y > pageHeight - 30) {
      doc.addPage();
      y = 18;
    }
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(title, margin, y);
    y += 3;
    const rows = [...events].sort((a, b) => a.atMs - b.atMs);
    autoTable(doc, {
      startY: y,
      head: [["Time of action", "Specific location", "Initial fuel", "Final fuel", amountLabel]],
      body: rows.length
        ? rows.map((event) => [
            input.formatWhen(event.atMs),
            placeLabels.get(event) || "Location unavailable",
            `${event.fromLevel.toFixed(1)} L`,
            `${event.toLevel.toFixed(1)} L`,
            `${Math.abs(event.deltaLiters).toFixed(1)} L`
          ])
        : [[{ content: empty, colSpan: 5, styles: { halign: "center", textColor: [100, 116, 139] } }]],
      styles: { fontSize: 8.5, cellPadding: 2 },
      headStyles: { fillColor: [248, 250, 252], textColor: [100, 116, 139], fontStyle: "normal" },
      margin: { left: margin, right: margin }
    });
    y = tableEndY(doc, y + 12);
  };
  eventTable("DRAINS", input.drains, "Fuel drained", "No drains in this period.");
  eventTable("REFILLS", input.refills, "Fuel added", "No refills in this period.");

  const pages = doc.getNumberOfPages();
  for (let page = 1; page <= pages; page += 1) {
    doc.setPage(page);
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text(`Page ${page} of ${pages}`, pageWidth - margin, pageHeight - 6, { align: "right" });
  }

  doc.save(`fuel-report-${safeFilenamePart(input.assetLabel)}.pdf`);
}
