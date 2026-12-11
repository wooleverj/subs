# cloud-data-service Specification

## Purpose

Provides the shared cloud data service that stores teams, players, games, and lineups for every visitor and keeps all clients on the same schedule.

## Requirements

### Requirement: Cloud is the source of truth

The system SHALL persist teams, players, games, segments, shifts, and shift splits in the cloud database. Browser storage MUST NOT be the authoritative store for this data.

#### Scenario: Data survives a browser reset
- **WHEN** a visitor creates a team and player, then clears site data or uses another browser
- **THEN** the team and player are still returned by the cloud API

#### Scenario: Two devices see the same data
- **WHEN** two visitors open the app at the same time
- **THEN** both see the same team list and game data from the cloud

### Requirement: Unauthenticated shared access

The system SHALL allow any visitor to view and modify all teams, players, and games without signing in. Version 1 has no accounts, ownership, or roles.

#### Scenario: Visitor edits data created by someone else
- **WHEN** one visitor creates a team and another visitor opens the app
- **THEN** the second visitor can see the team and rename or delete it

#### Scenario: No sign-in is required
- **WHEN** a first-time visitor opens the app URL
- **THEN** the app loads the shared data without prompting for credentials

### Requirement: Server-side lineup generation

The server SHALL generate and persist lineups when a game is created or re-shuffled. Generation MUST preserve the existing fairness behavior: rested players first, lowest total playtime next, a randomized tiebreaker when playtimes are equal, and a soft maximum-consecutive-shifts limit. Clients MUST NOT treat their own computed lineup as authoritative.

#### Scenario: Create a game
- **WHEN** a visitor submits a valid game configuration with at least five active players
- **THEN** the API creates the game, all segments, all shifts, and returns the generated lineups

#### Scenario: Re-shuffle a draft
- **WHEN** a visitor requests a re-shuffle for a draft game
- **THEN** the API replaces the generated lineups and the playtime spread stays within one substitution interval

### Requirement: Game lifecycle operations

The API SHALL support starting a game, advancing and un-completing shifts, recording an injury substitution with a 50/50 shift-time split, and recalculating future shifts after a mid-game roster change. Completed shifts MUST remain unchanged during recalculation, and prior playtime MUST carry into fairness calculations.

#### Scenario: Advance through a game
- **WHEN** a visitor completes the current shift
- **THEN** the API marks it completed and makes the next shift current, completing the segment or game when the last shift ends

#### Scenario: Injury substitution
- **WHEN** a visitor substitutes an injured on-court player during a shift
- **THEN** the API swaps only that player, records the split time, and recalculates later shifts using the updated active roster

#### Scenario: Mid-game roster change
- **WHEN** a visitor saves a changed active roster while a game is in progress
- **THEN** the API recalculates only the current and future shifts and leaves completed shifts intact

### Requirement: Online-only operation

The client SHALL require network connectivity for data reads and writes. When offline, it MUST show an unavailable state and MUST NOT queue, fake, or locally commit edits.

#### Scenario: Offline edit is blocked
- **WHEN** a visitor loses connectivity and attempts to save a change
- **THEN** the client reports that the cloud service is unreachable and does not persist the change locally

#### Scenario: Reconnect reloads shared data
- **WHEN** connectivity returns
- **THEN** the client reloads data from the API and shows the current shared state

### Requirement: Input validation and API errors

The API SHALL validate inputs before writing. Names MUST be non-empty, jersey numbers MUST be 0 through 99 when provided, at least five active players MUST be selected to create or start a game, and the substitution interval MUST NOT exceed the segment duration. Errors MUST return a consistent JSON shape with an appropriate HTTP status.

#### Scenario: Invalid player number
- **WHEN** a visitor submits a jersey number outside 0 through 99
- **THEN** the API rejects the request with a 4xx status and a field-level message, and no player is created

#### Scenario: Too few active players
- **WHEN** a visitor tries to create or start a game with fewer than five active players
- **THEN** the API rejects the request with a 4xx status and the game is not created or started

### Requirement: Fresh-start data policy

The system MUST NOT migrate or upload existing IndexedDB data. Local data MAY be ignored or cleared, and every cloud deployment starts with an empty dataset.

#### Scenario: Existing local teams are not uploaded
- **WHEN** a visitor with existing local teams first opens the cloud app
- **THEN** those local teams do not appear in the shared team list

### Requirement: Consistent snapshot and read-after-write

The API SHALL provide a bootstrap read that returns all data needed to render the team list and a selected game plan consistently. A successful write MUST be visible to subsequent reads.

#### Scenario: Bootstrap returns shared state
- **WHEN** the client requests bootstrap data
- **THEN** the response contains the current teams, players, games, segments, shifts, and shift splits

#### Scenario: Write is visible to the next read
- **WHEN** a visitor creates a team and the client immediately re-reads bootstrap data
- **THEN** the new team appears in the response

### Requirement: Concurrent edits resolve deterministically

The system SHALL resolve overlapping updates to the same record with last-write-wins semantics. Clients SHALL be able to refresh to observe changes made by other visitors.

#### Scenario: Two updates to the same team
- **WHEN** two visitors rename the same team and both writes succeed
- **THEN** a subsequent read returns the value from the later accepted write
