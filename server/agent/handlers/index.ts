import { Registry } from "../registry.ts";
import { adultHandler } from "./adult.ts";
import { backlogHandler } from "./backlog.ts";
import { bookingHandler } from "./booking.ts";
import { cardHandler } from "./card.ts";
import { contactHandler } from "./contact.ts";
import { dayStatusHandler } from "./day-status.ts";
import { deliveryHandler } from "./delivery.ts";
import { listItemHandler } from "./list-item.ts";
import { reminderHandler } from "./reminder.ts";
import { routineHandler } from "./routine.ts";
import { shopHandler } from "./shop.ts";
import { dayView, oneThingView } from "./views.ts";

/** GT-13: the house's handlers, in the order In view lists their things. A new kind of thing is one more line here. */
export function houseRegistry(): Registry {
  return new Registry([
    adultHandler,
    contactHandler,
    cardHandler,
    reminderHandler,
    routineHandler,
    listItemHandler,
    dayStatusHandler,
    bookingHandler,
    deliveryHandler,
    backlogHandler,
    shopHandler,
    oneThingView,
    dayView,
  ]);
}
