// KpiCard (step 19): one to three headline numbers, with the rows behind them
// as a small table when there are any.
//
// Display only: it calls no tool back, so it can't change anything. All data is
// the tool's own result, already scoped to the signed-in company (and, for a
// draft or an import, to the person). shared/kpi.ts turns each result into what
// is shown here.
//
// Untrusted text: names, cities and reasons are rendered as React text.
import { DataTable, Heading, KpiCards, Screen, mount } from "../shared/library";
import { toKpiView } from "../shared/kpi";

function KpiCard({ data }: { data: unknown }) {
  const v = toKpiView(data);
  if (!v) return <p className="error" role="alert">This screen can't show that result.</p>;
  return (
    <section aria-label={v.title}>
      <Heading title={v.title} note={v.note} />
      {v.kpis.length > 0 && <KpiCards items={v.kpis} />}
      {v.table && (
        <DataTable
          columns={v.table.columns.map((c, i) => ({ key: c.label, header: c.label, num: c.num, cell: (row: string[]) => row[i] }))}
          rows={v.table.rows}
          rowKey={(_, i) => i}
        />
      )}
      {v.footnote && <p className="muted">{v.footnote}</p>}
    </section>
  );
}

mount(
  <Screen<unknown> name="StockroomKpiCard" loading="Loading…">
    {(data) => <KpiCard data={data} />}
  </Screen>,
);
