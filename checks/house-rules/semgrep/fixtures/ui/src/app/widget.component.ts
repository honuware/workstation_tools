// Planted examples for the TypeScript semgrep rules. A line `ruleid: <id>` means the next line
// must produce that finding; any finding without a marker (a hit on the right form) fails the test.
import { Component } from '@angular/core';

// ruleid: ts-inline-component-template
@Component({
  selector: 'app-inline-template',
  template: '<p>hello</p>',
})
export class InlineTemplateComponent {}

// ruleid: ts-inline-component-styles
@Component({
  selector: 'app-inline-styles',
  templateUrl: './widget.component.html',
  styles: ['p { margin: 0 }'],
})
export class InlineStylesComponent {}

// ruleid: ts-app-component-selector-prefix
@Component({
  selector: 'hw-wrong-prefix',
  templateUrl: './widget.component.html',
  styleUrls: ['./widget.component.scss'],
})
export class WrongPrefixComponent {}

// The right form: app- prefix, separate files.
@Component({
  selector: 'app-good',
  templateUrl: './widget.component.html',
  styleUrls: ['./widget.component.scss'],
})
export class GoodComponent {}

// An attribute selector is fine.
@Component({
  selector: '[appGoodAttribute]',
  templateUrl: './widget.component.html',
  styleUrls: ['./widget.component.scss'],
})
export class GoodAttributeComponent {}
