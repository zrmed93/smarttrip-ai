import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import type { ItineraryDay } from '../../core/models';
import { TndPipe } from '../../shared/tnd.pipe';

@Component({
  selector: 'app-day-schedule',
  imports: [TndPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <ol class="relative space-y-3 border-l-2 border-teal-100 pl-5">
      @for (day of days(); track day.day) {
        <li class="relative">
          <span
            class="absolute -left-[31px] top-1 flex size-5 items-center justify-center rounded-full bg-teal-600 text-[10px] font-bold text-white"
            aria-hidden="true"
            >{{ day.day }}</span
          >
          <button
            type="button"
            class="flex w-full items-center justify-between gap-2 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-teal-600"
            [attr.aria-expanded]="!collapsed().has(day.day)"
            (click)="toggle(day.day)"
          >
            <span class="text-sm font-semibold text-slate-900">Day {{ day.day }} · {{ day.title }}</span>
            <span class="shrink-0 text-xs tabular-nums text-slate-500">
              ~{{ day.estimatedCost | tnd }} <span aria-hidden="true">{{ collapsed().has(day.day) ? '▸' : '▾' }}</span>
            </span>
          </button>
          @if (!collapsed().has(day.day)) {
            <ul class="mt-1.5 space-y-1">
              @for (activity of day.activities; track $index) {
                <li class="flex gap-2 text-sm text-slate-600"><span class="text-teal-500" aria-hidden="true">•</span>{{ activity }}</li>
              }
            </ul>
          }
        </li>
      }
    </ol>
    <p class="mt-3 flex justify-between border-t border-slate-100 pt-2 text-xs text-slate-500">
      <span>Activities, meals & transport (estimate, not charged)</span>
      <span class="font-medium tabular-nums">~{{ total() | tnd }}</span>
    </p>
  `,
})
export class DaySchedule {
  readonly days = input.required<ItineraryDay[]>();

  protected readonly collapsed = signal(new Set<number>());
  protected readonly total = computed(() => this.days().reduce((sum, d) => sum + d.estimatedCost, 0));

  protected toggle(day: number): void {
    this.collapsed.update((set) => {
      const next = new Set(set);
      if (next.has(day)) next.delete(day);
      else next.add(day);
      return next;
    });
  }
}
