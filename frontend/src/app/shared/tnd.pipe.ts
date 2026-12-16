import { Pipe, type PipeTransform } from '@angular/core';

const format = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** 1500 -> "1,500.00 TND". Display only: amounts that get charged are computed by booking-service. */
export function formatTnd(value: number | null | undefined, withCurrency = true): string {
  if (value === null || value === undefined || Number.isNaN(value)) return '–';
  const amount = format.format(value);
  return withCurrency ? `${amount} TND` : amount;
}

@Pipe({ name: 'tnd' })
export class TndPipe implements PipeTransform {
  transform(value: number | null | undefined, withCurrency = true): string {
    return formatTnd(value, withCurrency);
  }
}
