import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { DataTable, DataTableTestId } from "./DataTable";
import type { DataTableColumn } from "./DataTable";

interface Row {
  id: string;
  name: string;
  status: string;
}

const ROWS: Row[] = [
  { id: "r1", name: "Add SSO", status: "done" },
  { id: "r2", name: "Verify SSO", status: "working" },
];

const COLUMNS: DataTableColumn<Row>[] = [
  { key: "name", label: "Name", width: "flex" },
  { key: "status", label: "Status", width: "sm" },
];

describe("DataTable", () => {
  it("renders a sort button on sortable columns only and reports the clicked key", async () => {
    const onSortChange = vi.fn();
    const columns: DataTableColumn<Row>[] = [
      { key: "name", label: "Name", width: "flex", sortable: true },
      { key: "status", label: "Status", width: "sm" },
    ];
    render(
      <DataTable
        columns={columns}
        getRowKey={(r) => r.id}
        onSortChange={onSortChange}
        rows={ROWS}
        sort={{ key: "name", dir: "asc" }}
      />,
    );
    expect(screen.getByTestId(`${DataTableTestId.HeaderCell}-name`)).toHaveAttribute(
      "aria-sort",
      "ascending",
    );
    expect(screen.getByTestId(`${DataTableTestId.HeaderCell}-status`)).not.toHaveAttribute(
      "aria-sort",
    );
    expect(screen.queryByTestId(`${DataTableTestId.SortButton}-status`)).toBeNull();
    await userEvent.click(screen.getByTestId(`${DataTableTestId.SortButton}-name`));
    expect(onSortChange).toHaveBeenCalledWith("name");
  });

  it("marks an unsorted sortable column as aria-sort none", () => {
    const columns: DataTableColumn<Row>[] = [
      { key: "name", label: "Name", width: "flex", sortable: true },
    ];
    render(
      <DataTable
        columns={columns}
        getRowKey={(r) => r.id}
        onSortChange={() => {}}
        rows={ROWS}
        sort={{ key: "other", dir: "desc" }}
      />,
    );
    expect(screen.getByTestId(`${DataTableTestId.HeaderCell}-name`)).toHaveAttribute(
      "aria-sort",
      "none",
    );
  });

  it("indents a row's first cell by its depth", () => {
    render(
      <DataTable
        columns={COLUMNS}
        getRowDepth={(r) => (r.id === "r2" ? 2 : 0)}
        getRowKey={(r) => r.id}
        rows={ROWS}
      />,
    );
    expect(screen.getByTestId(`${DataTableTestId.Cell}-r2-name`)).toHaveAttribute(
      "data-depth",
      "2",
    );
    expect(screen.getByTestId(`${DataTableTestId.Cell}-r1-name`)).not.toHaveAttribute("data-depth");
  });

  it("renders a header cell per column and a row per item using the default cell renderer", () => {
    render(<DataTable columns={COLUMNS} getRowKey={(r) => r.id} rows={ROWS} />);
    expect(screen.getByTestId(`${DataTableTestId.HeaderCell}-name`)).toHaveTextContent("Name");
    expect(screen.getByTestId(`${DataTableTestId.Cell}-r1-name`)).toHaveTextContent("Add SSO");
    expect(screen.getByTestId(`${DataTableTestId.Cell}-r2-status`)).toHaveTextContent("working");
  });

  it("uses a column's custom render when given", () => {
    const columns: DataTableColumn<Row>[] = [
      { key: "name", label: "Name", width: "flex" },
      { key: "status", label: "Status", width: "sm", render: (row) => `[${row.status}]` },
    ];
    render(<DataTable columns={columns} getRowKey={(r) => r.id} rows={ROWS} />);
    expect(screen.getByTestId(`${DataTableTestId.Cell}-r1-status`)).toHaveTextContent("[done]");
  });

  it("renders a string empty message when rows is empty", () => {
    render(<DataTable columns={COLUMNS} empty="No results." getRowKey={(r) => r.id} rows={[]} />);
    expect(screen.getByTestId(DataTableTestId.Empty)).toHaveTextContent("No results.");
    expect(screen.queryByTestId(`${DataTableTestId.Row}-r1`)).not.toBeInTheDocument();
  });

  it("renders a ReactNode empty slot when rows is empty", () => {
    render(
      <DataTable
        columns={COLUMNS}
        empty={<button type="button">New task</button>}
        getRowKey={(r) => r.id}
        rows={[]}
      />,
    );
    expect(screen.getByTestId(DataTableTestId.Empty)).toHaveTextContent("New task");
  });

  it("renders a loading row instead of rows when loading", () => {
    render(<DataTable loading columns={COLUMNS} getRowKey={(r) => r.id} rows={ROWS} />);
    expect(screen.getByTestId(DataTableTestId.Loading)).toBeInTheDocument();
    expect(screen.queryByTestId(`${DataTableTestId.Row}-r1`)).not.toBeInTheDocument();
  });

  it("applies the sticky-header class when stickyHeader is set", () => {
    render(<DataTable stickyHeader columns={COLUMNS} getRowKey={(r) => r.id} rows={ROWS} />);
    expect(screen.getByTestId(DataTableTestId.Header)).toHaveClass("sticky");
  });

  it("makes a row keyboard-activatable and click-activatable when onRowClick is given", async () => {
    const onRowClick = vi.fn();
    render(
      <DataTable columns={COLUMNS} getRowKey={(r) => r.id} onRowClick={onRowClick} rows={ROWS} />,
    );
    const row = screen.getByTestId(`${DataTableTestId.Row}-r1`);
    expect(row).toHaveAttribute("role", "button");
    expect(row).toHaveAttribute("tabIndex", "0");
    row.focus();
    await userEvent.keyboard("{Enter}");
    expect(onRowClick).toHaveBeenCalledWith(ROWS[0]);
    await userEvent.click(screen.getByTestId(`${DataTableTestId.Row}-r2`));
    expect(onRowClick).toHaveBeenCalledWith(ROWS[1]);
  });

  it("renders a stretched row link when rowHref is given, taking precedence over onRowClick", () => {
    const onRowClick = vi.fn();
    render(
      <DataTable
        columns={COLUMNS}
        getRowKey={(r) => r.id}
        onRowClick={onRowClick}
        rowHref={(r) => `/tasks/${r.id}`}
        rows={ROWS}
      />,
    );
    const links = screen.getAllByTestId(DataTableTestId.RowLink);
    expect(links[0]).toHaveAttribute("href", "/tasks/r1");
    expect(screen.getByTestId(`${DataTableTestId.Row}-r1`)).not.toHaveAttribute("role", "button");
  });

  it("hideOnPhone drops a column's header and cells below md and lets the table fit the phone", () => {
    const columns: DataTableColumn<Row>[] = [
      { key: "name", label: "Name", width: "flex" },
      { key: "status", label: "Status", width: "sm", hideOnPhone: true },
    ];
    render(<DataTable columns={columns} getRowKey={(r) => r.id} rows={ROWS} />);
    expect(screen.getByTestId(`${DataTableTestId.HeaderCell}-status`)).toHaveClass("max-md:hidden");
    expect(screen.getByTestId(`${DataTableTestId.Cell}-r1-status`)).toHaveClass("max-md:hidden");
    expect(screen.getByTestId(`${DataTableTestId.Cell}-r1-name`)).not.toHaveClass("max-md:hidden");
    expect(screen.getByTestId(DataTableTestId.Root)).not.toHaveClass("max-md:min-w-[640px]");
  });

  it("keeps the sideways-scrolling phone width when no column hides", () => {
    render(<DataTable columns={COLUMNS} getRowKey={(r) => r.id} rows={ROWS} />);
    expect(screen.getByTestId(DataTableTestId.Root)).toHaveClass("max-md:min-w-[640px]");
  });

  it("a single-column table fits the phone", () => {
    render(<DataTable columns={COLUMNS.slice(0, 1)} getRowKey={(r) => r.id} rows={ROWS} />);
    expect(screen.getByTestId(DataTableTestId.Root)).not.toHaveClass("max-md:min-w-[640px]");
  });
});
