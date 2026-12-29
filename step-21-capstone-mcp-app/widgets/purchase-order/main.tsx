// The purchase-order card: get_purchase_order's result. Display only. A manager
// approves or cancels in the chat, where the server asks them to confirm.
import type { Order } from "../shared/inventory";
import { Screen, mount } from "../shared/library";
import { OrderDetails } from "../shared/order";

mount(<Screen<Order> name="PurchaseOrderCard" loading="Loading the order…">{(order) => <OrderDetails order={order} />}</Screen>);
