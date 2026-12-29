import type { Review } from "../shared/inventory";
import { Screen, mount } from "../shared/library";
import { ReorderForm } from "./screen";

mount(
  <Screen<Review> name="ReorderForm" loading="Working out what to reorder…">
    {(review, app) => <ReorderForm app={app} review={review} />}
  </Screen>,
);
