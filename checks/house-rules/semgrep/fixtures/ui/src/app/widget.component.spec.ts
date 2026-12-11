import { TestBed } from '@angular/core/testing';
import { MatDialog } from '@angular/material/dialog';

describe('planted examples', () => {
  it('spies on the wrong dialog', () => {
    // ruleid: ts-spy-on-testbed-matdialog
    spyOn(TestBed.inject(MatDialog), 'open');
  });

  it('spies on the component own dialog (right form)', () => {
    const fixture = { componentInstance: { dialog: { open: () => undefined } } };
    spyOn(fixture.componentInstance.dialog, 'open');
  });
});
