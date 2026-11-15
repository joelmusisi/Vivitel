import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { buildDetailReportExcelWorkbook } from "./reportExcelStyles";

const header = {
  title: "Mileage Detail Report",
  dateRangeLabel: "09/11/2026 to 15/11/2026",
  statusLabel: "Data verified",
  organisation: "EAST AFRICA",
  dealer: "AFRICA",
  database: "TRANSFLEET SERVICES",
  site: "WJL"
};
const mapUrl = "https://www.google.com/maps/search/?api=1&query=2.1%2C31.4";

const load = async (buffer: ExcelJS.Buffer) => {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as ArrayBuffer);
  return workbook.worksheets[0];
};

const fontSizes = (worksheet: ExcelJS.Worksheet, fromRow: number) => {
  const sizes = new Set<number>();
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber < fromRow) return;
    row.eachCell({ includeEmpty: false }, (cell) => sizes.add(Number(cell.font?.size)));
  });
  return [...sizes];
};

describe("buildDetailReportExcelWorkbook", () => {
  it("writes the table (headings, rows, totals) in font size 9", async () => {
    const worksheet = await load(
      await buildDetailReportExcelWorkbook({
        header,
        headers: ["Date", "Start Location", "Start Odometer (km)", "End Odometer (km)", "Distance (km)"],
        body: [],
        sections: [
          {
            info: [["Asset Description", "Patrol 3"], ["Registration Number", "UA 956EW"]],
            rows: [
              ["09/11/2026", "Serule B, Buliisa", "19202.6", "19206.1", "3.48"],
              ["Totals", "", "19202.6", "19206.1", "3.48"]
            ]
          }
        ],
        sheetName: "Movement Report",
        logoDataUrl: null
      })
    );
    // Row 1 is the report title (kept larger); everything from the date line down is size 9.
    expect(Number(worksheet.getCell(1, 1).font?.size)).toBeGreaterThanOrEqual(12);
    expect(fontSizes(worksheet, 2)).toEqual([9]);
  });

  it("uses size 9 on a flat table too, and turns map URLs into links", async () => {
    const worksheet = await load(
      await buildDetailReportExcelWorkbook({
        header,
        headers: ["Asset Description", "Distance (km)", "End Location URL"],
        body: [["Patrol 3", "60.00", mapUrl]],
        sheetName: "Report",
        logoDataUrl: null
      })
    );
    expect(fontSizes(worksheet, 2)).toEqual([9]);
    const link = worksheet.getCell(9, 3).value as { text?: string; hyperlink?: string };
    expect(link.hyperlink).toBe(mapUrl);
    expect(link.text).toBe("Open in Google Maps");
  });
});
