/**
 * The dish rail, rendered.
 *
 * No browser will connect in this environment, so the UI is checked the next best way: rendered in
 * happy-dom and read the way a screen reader would. These assertions are about what the diner can
 * actually perceive -- that a blocked dish still appears and says why, that a veg mark is
 * announced rather than being decorative, and that a price is on the screen and not only in prose.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DishCards, DishSkeleton, Rating } from './DishCards';
import type { DishCard } from '../types';

// This config does not auto-clean between tests, so renders would otherwise stack up and every
// query would find two of everything.
afterEach(() => {
  cleanup();
});

function dish(over: Partial<DishCard> = {}): DishCard {
  return {
    dish_id: 'D1',
    name: 'Pani Puri (Regular)',
    price: 92,
    rating: 4.4,
    veg_type: 'veg',
    spice_level: 3,
    restaurant_id: 'R109',
    restaurant_name: 'Urban Junction 109',
    eta_minutes: 29,
    blocked_reason: null,
    ...over,
  };
}

describe('the dish rail', () => {
  it('puts the price, the kitchen and the wait on the screen', () => {
    render(<DishCards dishes={[dish()]} />);
    expect(screen.getByText('Pani Puri (Regular)')).toBeTruthy();
    expect(screen.getByText('Rs 92')).toBeTruthy();
    expect(screen.getByText('Urban Junction 109')).toBeTruthy();
    expect(screen.getByText('29 min')).toBeTruthy();
  });

  it('announces the veg mark instead of leaving it as decoration', () => {
    render(<DishCards dishes={[dish({ veg_type: 'nonveg', name: 'Prawn Curry' })]} />);
    expect(screen.getByRole('img', { name: 'Non-vegetarian' })).toBeTruthy();
  });

  it('labels the rating for anyone who cannot see the colour', () => {
    render(<Rating value={4.4} />);
    expect(screen.getByLabelText('Rated 4.4 out of 5')).toBeTruthy();
  });

  it('calls a dish spicy only at level 4 and above', () => {
    const { unmount } = render(<DishCards dishes={[dish({ spice_level: 3 })]} />);
    expect(screen.queryByText('spicy')).toBeNull();
    unmount();
    render(<DishCards dishes={[dish({ spice_level: 4 })]} />);
    expect(screen.getByText('spicy')).toBeTruthy();
  });

  /*
   * The guardrail is most worth seeing at the moment it fires. A blocked dish that vanished from
   * the rail would make the refusal invisible and the catalogue look thin instead.
   */
  it('keeps a dish the diner cannot eat, and shows the reason', () => {
    render(
      <DishCards
        dishes={[dish({ dish_id: 'D9', name: 'Peanut Chikki', blocked_reason: 'Contains peanut, which you are allergic to.' })]}
      />,
    );
    expect(screen.getByText('Peanut Chikki')).toBeTruthy();
    expect(screen.getByText('Contains peanut, which you are allergic to.')).toBeTruthy();
    expect(screen.getByText('1 you cannot eat')).toBeTruthy();
  });

  it('offers no Add on a dish the diner cannot eat', () => {
    render(<DishCards dishes={[dish({ blocked_reason: 'Not vegetarian.' })]} onPick={vi.fn()} />);
    expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
  });

  it('asks Genie for the dish rather than reaching past it', async () => {
    const onPick = vi.fn();
    render(<DishCards dishes={[dish()]} onPick={onPick} />);
    await userEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ dish_id: 'D1' }));
  });

  it('counts the options it is showing', () => {
    render(<DishCards dishes={[dish(), dish({ dish_id: 'D2', name: 'Pav Bhaji' })]} />);
    const rail = screen.getByRole('region', { name: 'Dishes found' });
    expect(within(rail).getByText('2 options')).toBeTruthy();
  });

  it('shows nothing at all when a search found nothing', () => {
    const { container } = render(<DishCards dishes={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it('hides the placeholder rail from assistive technology', () => {
    const { container } = render(<DishSkeleton />);
    expect(container.querySelector('[aria-hidden="true"]')).toBeTruthy();
    expect(screen.queryByRole('region')).toBeNull();
  });
});
