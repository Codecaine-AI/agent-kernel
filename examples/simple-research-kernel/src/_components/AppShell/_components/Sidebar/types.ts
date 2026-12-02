import { Schema } from "effect";

import { ICON_NAMES, type IconName } from "@/shared/_components/Icon";

export interface NavItemConfig {
	readonly id: string;
	readonly label: string;
	readonly href: string;
	/** Required in practice for top-level items: the collapsed rail shows only icons. */
	readonly icon?: IconName;
	/** The exact current page: `aria-current="page"`. Set by `resolveNav`. */
	readonly current?: boolean;
	/** Holds the current page below it: `data-active="true"`. Set by `resolveNav`. */
	readonly active?: boolean;
	/** Draws a `.ds-sidebar-divider` after this item. */
	readonly dividerAfter?: boolean;
	/** Subnav. Rendered only while this item is current or active. */
	readonly children?: ReadonlyArray<NavItemConfig>;
}

export const NavItemConfig: Schema.Codec<NavItemConfig> = Schema.Struct({
	id: Schema.String,
	label: Schema.String,
	href: Schema.String,
	icon: Schema.optionalKey(Schema.Literals(ICON_NAMES)),
	current: Schema.optionalKey(Schema.Boolean),
	active: Schema.optionalKey(Schema.Boolean),
	dividerAfter: Schema.optionalKey(Schema.Boolean),
	children: Schema.optionalKey(Schema.Array(Schema.suspend((): Schema.Codec<NavItemConfig> => NavItemConfig)))
});

export const NavSection = Schema.Struct({
	id: Schema.String,
	/** Accessible name of the `<nav>`. */
	label: Schema.String,
	/** Shows the label as a visible `.ds-nav-heading` (hidden in the rail). */
	showHeading: Schema.optionalKey(Schema.Boolean),
	/** `'end'` pushes this nav to the bottom of the sidebar. */
	placement: Schema.optionalKey(Schema.Literals(["start", "end"])),
	items: Schema.Array(NavItemConfig)
});
export type NavSection = typeof NavSection.Type;
