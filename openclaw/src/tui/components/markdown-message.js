// Markdown message component renders markdown chat content in the TUI.
import { Container, Spacer } from "@earendil-works/pi-tui";
import { markdownTheme } from "../theme/theme.js";
import { HyperlinkMarkdown } from "./hyperlink-markdown.js";
/** Container-backed markdown message that can update text in place. */
export class MarkdownMessageComponent extends Container {
    body;
    constructor(text, y, defaultTextStyle, options) {
        super();
        this.body = new HyperlinkMarkdown(text, 0, y, markdownTheme, defaultTextStyle, options);
        this.addChild(new Spacer(1));
        this.addChild(this.body);
    }
    /** Updates the rendered markdown without replacing the component. */
    setText(text) {
        this.body.setText(text);
    }
}
