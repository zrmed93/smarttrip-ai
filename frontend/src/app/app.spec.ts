import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { App } from './app';

describe('App', () => {
  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
  });

  it('renders the shell and loads the sidebar data', () => {
    const fixture = TestBed.createComponent(App);
    // Not whenStable(): it would wait for the HTTP calls this test deliberately leaves open.
    fixture.detectChanges();
    const http = TestBed.inject(HttpTestingController);

    expect((fixture.nativeElement as HTMLElement).querySelector('h1')?.textContent).toContain('SmartTrip AI');
    expect(http.match('/api/core/wallets/1')).toHaveLength(1);
    expect(http.match('/api/core/bookings/1')).toHaveLength(1);
    expect(http.match('/api/ai/documents')).toHaveLength(1);
  });
});
