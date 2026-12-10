"use client";

import Decimal from "decimal.js";
import { dateLabel } from "@/lib/domain";
import type { CostReport, NotebookMoney } from "@/lib/notebook-costs";
import { AreaChart, BarList, Donut, ProfitHero, StatTile, usd, usdWhole } from "./charts";
import { useCompact } from "./compact";
import { StatusDot } from "./primitives";

export type MoneyData = CostReport & { summary: NotebookMoney; change: number | null };
const money = (value: string | number | null) => value === null ? "—" : usd(Number(value));
function percent(value: number) { return new Decimal(value).mul(100).toDecimalPlaces(0).toFixed() + "%"; }

export function Money({ data }: { data: MoneyData }) {
  const { summary, products, ingredients, purchases, change } = data;
  const compact = useCompact();
  const profitPending = summary.materialsIncomplete || summary.paymentIncomplete;
  const estimate = summary.materialsIncomplete || summary.feeEstimated || summary.paymentIncomplete || products.some((product) => product.missing_ingredients.length > 0);
  const shareOfSales = (amount: number) => summary.sales > 0 ? percent(new Decimal(amount).div(summary.sales).toNumber()) + " of sales" : undefined;
  const byId = new Map(ingredients.map((item) => [item.id,item]));
  const prices = purchases.filter(({ total_cents, pack_quantity }) => total_cents !== null && pack_quantity > 0);
  return <section className="stack hb-page" aria-label="Operating results">
    <div className="nb-money-top">
      <ProfitHero profit={profitPending ? null : summary.profit} kept={profitPending ? null : summary.kept} estimate={estimate} values={summary.days.map(({ sales, costs }) => new Decimal(sales).minus(costs).toNumber())}
        trend={change !== null ? `${change > 0 ? "+" : ""}${percent(change)} vs previous period` : undefined} />
      <StatTile label="Sales" value={usdWhole(summary.sales)} color="sale" detail={summary.orderCount ?
        `${summary.orderCount} orders · avg ${usdWhole(new Decimal(summary.sales).div(summary.orderCount).toNumber())}` : "No paid orders"} />
      <StatTile label={compact ? "Goods cost" : "Cost of goods"} value={summary.materialsIncomplete ? "—" : usdWhole(summary.cogs)}
        color="cost" detail={summary.materialsIncomplete ? "Pending costs" : shareOfSales(summary.cogs)} />
      <StatTile label="Card fees" value={(summary.feeEstimated ? "≈" : "") + usdWhole(summary.fees)} color="fee" detail={shareOfSales(summary.fees)} />
    </div>
    {estimate && <p className="nb-money-note">{[
      summary.materialsIncomplete && "Some orders are missing ingredient or packaging costs.",
      summary.feeEstimated && "Some card fees are estimated.",
      summary.paymentIncomplete && "Some payment records are incomplete.",
      products.some((product) => product.missing_ingredients.length) && "Some current product costs are incomplete.",
    ].filter(Boolean).join(" ")}</p>}
    {!summary.orderCount && <p className="muted">No paid orders in this period.</p>}
    <AreaChart days={summary.days}/>
    <div className="nb-money-pair">
      {!profitPending && <Donut kept={summary.kept} slices={[{ name: "Profit", amount: summary.profit }, { name: "Ingredients", amount: summary.ingredients },
        { name: "Packaging", amount: summary.packaging }, { name: "Card fees", amount: summary.fees }]}/>}
      <BarList items={summary.sellers.slice(0,6)} />
    </div>
    <section className="nb-money-card stack compact">
      <header className="line"><h2>Cost per item</h2><StatusDot tone="info">Updated from your purchases</StatusDot></header>
      <p className="muted">Now = what is on your shelf. Next batch = at your latest prices.</p>
      {products.length ? <table className="nb-product-costs">
        <thead><tr><th scope="col">Item</th><th scope="col">Sells for</th><th scope="col">Now</th><th scope="col">Next batch</th><th scope="col">Margin</th></tr></thead>
        <tbody>{products.map(({ id, name, price, cost_now, cost_next, margin, missing_ingredients, color }) => {
          const delta = cost_next !== null && cost_now !== null ? new Decimal(cost_next).minus(cost_now).toDecimalPlaces(2) : null;
          const partial = missing_ingredients.length > 0;
          const marginValue = margin === null ? null : Number(margin);
          return <tr key={id}>
            <th scope="row"><span className="nb-price-dot" style={{ background: `var(--chart-${color})` }}/>{name}
              {partial && <small>Missing {missing_ingredients.join(", ")}</small>}</th>
            <td>{price === null ? "—" : usd(price / 100)}</td><td>{partial && cost_now !== null ? "≈" : ""}{money(cost_now)}</td>
            <td>{partial && cost_next !== null ? "≈" : ""}{money(cost_next)}
              {delta && <small data-change={delta.gt(0) ? "up" : delta.lt(0) ? "down" : "same"}>{delta.isZero() ? "No change" :
                `${delta.gt(0) ? "+" : "−"}${usd(delta.abs().toNumber())}`}</small>}</td>
            <td>{marginValue === null ? "—" : <span className="nb-margin" data-level={marginValue < .5 ? "danger" : marginValue < .75 ? "warn" : "ready"}>{partial ? "≈" : ""}{percent(marginValue)}</span>}</td>
          </tr>;
        })}</tbody>
      </table> : <p className="muted">There are no mapped products to cost yet.</p>}
    </section>
    <section className="nb-money-card stack compact">
      <h2>Prices you logged</h2>
      {prices.length ? <ul className="nb-purchase-history">{prices.slice(0,10).map((purchase,index) => {
        const prior = prices.slice(index + 1).find((entry) => entry.item_id === purchase.item_id);
        const base = new Decimal(purchase.total_cents!).div(purchase.base_quantity);
        const previous = prior ? new Decimal(prior.total_cents!).div(prior.base_quantity) : null;
        const within90 = prices.filter((entry) => entry.item_id === purchase.item_id &&
          Date.parse(purchase.purchased_on) - Date.parse(entry.purchased_on) >= 0 &&
          Date.parse(purchase.purchased_on) - Date.parse(entry.purchased_on) <= 90 * 86400000).length >= 3;
        const change = previous?.gt(0) && within90 ? base.minus(previous).div(previous).toNumber() : null;
        return <li key={purchase.id}>
          <time dateTime={purchase.purchased_on} data-change={change === null ? "same" : change > 0 ? "up" : "down"}>
            <small>{dateLabel(purchase.purchased_on,{ month: "short" })}</small><strong>{Number(purchase.purchased_on.slice(-2))}</strong></time>
          <span><strong>{byId.get(purchase.item_id)?.name ?? "Inventory item"}</strong>
            <small>{purchase.pack_quantity} {purchase.pack_unit} for {usd(purchase.total_cents! / 100)}{purchase.store ? " · " + purchase.store : ""}</small></span>
          <span><strong>{usd(new Decimal(purchase.total_cents!).div(purchase.pack_quantity).div(100).toNumber())}/{purchase.pack_unit}</strong>
            {change !== null && <small data-change={change > 0 ? "up" : "down"}>{change > 0 ? "+" : ""}{percent(change)}</small>}</span>
        </li>;
      })}</ul> : <p className="muted">No purchase prices have been recorded.</p>}
      <p className="nb-money-note">Tell the assistant the ingredient, quantity, unit and total you paid. Your prices update when you confirm the purchase.</p>
    </section>
  </section>;
}
