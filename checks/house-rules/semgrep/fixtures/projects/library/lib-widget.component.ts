import { Component } from '@angular/core';

// ruleid: ts-library-component-selector-prefix
@Component({
  selector: 'app-in-the-library',
  templateUrl: './lib-widget.component.html',
})
export class InTheLibraryComponent {}

// The right form: hw- prefix.
@Component({
  selector: 'hw-good',
  templateUrl: './lib-widget.component.html',
})
export class GoodLibraryComponent {}
