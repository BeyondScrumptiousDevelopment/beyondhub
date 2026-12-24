-- The risk assessment hazards from the Beyond Scrumptious template (Live Mini Pancakes), with its columns:
-- Applies to | Hazard | Who is at risk | Risk level | Control measures | Further action
-- Rows marked Croffle, Cake or Outdoor are only used for those bookings. Only replaces the starter list
-- added in 0017, so hazards that have already been edited are kept.
UPDATE settings SET risk_assessment_rows = 'All | Electrical equipment & cables | Staff, Guests | Medium | Equipment visually inspected prior to each event; maintained in safe working condition; cables secured or kept away from walkways; power source within 4.5m | None required
Pancake | Hot equipment (pancake machines) | Staff, Guests (especially children) | Medium | Equipment kept behind serving area; barriers in place; only trained staff operate equipment; constant supervision | None required
Croffle | Hot equipment (croffle irons) | Staff, Guests (especially children) | Medium | Equipment kept behind serving area; barriers in place; only trained staff operate equipment; constant supervision | None required
All | Trips & slips (cables, spillages) | Staff, Guests | Low | Cables secured where necessary; work area kept clean and dry; spillages cleaned immediately | None required
All | Allergens (dairy, gluten, etc.) | Guests with allergies | Medium | Allergens clearly displayed; no nut products used in restricted venues (e.g. school halls); staff aware of allergen risks | None required
All | Food contamination / hygiene | Guests | Low | Gloves used where appropriate; regular hand hygiene; clean preparation and serving practices followed | None required
Pancake, Croffle | Guest interaction with equipment | Guests (especially children) | Medium | Barriers in place; staff manage guest flow; safe serving distance maintained at all times | None required
Cake | Cake stand stability | Guests | Low | Cake set up on a sturdy, level table away from walkways; tiers supported internally; table not moved once set up | None required
Outdoor | Weather (wind, rain, heat) | Staff, Guests | Medium | Gazebo weighted on every leg; electrics kept covered and off the ground; food kept shaded; service paused in high winds or heavy rain | None required
All | Compliance & insurance | Staff, Guests | Low | Valid Public Liability Insurance; Level 2 Health & Safety certification; standard procedures followed | None required'
WHERE id = 1 AND substr(risk_assessment_rows, 1, 62) = 'All | Manual handling: carrying equipment and stock in and out';
