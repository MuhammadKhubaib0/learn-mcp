import type { StockPage } from "../shared/inventory";
import { Screen, mount } from "../shared/library";
import { StockTable } from "./screen";

mount(
  <Screen<StockPage> name="StockTable" loading="Loading the stock…">
    {/* A new list_stock result starts a fresh table. */}
    {(page, app) => <StockTable key={JSON.stringify(page)} app={app} first={page} />}
  </Screen>,
);
