import type { Dashboard } from "../shared/inventory";
import { Screen, mount } from "../shared/library";
import { StockDashboard } from "./screen";

mount(<Screen<Dashboard> name="StockDashboard" loading="Loading the numbers…">{(data) => <StockDashboard data={data} />}</Screen>);
