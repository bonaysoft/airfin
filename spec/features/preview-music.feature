Feature: Preview music library

  @api @preview-music/scan-and-play
  Scenario: Every pull request preview has music to scan and play
    Given the shared pull request preview is prepared
    When a maintainer opens the setup status
    Then the preview has fixture storage and a music library
    When the maintainer scans the fixture library
    Then it lists the FLAC, MP3, and M4A tracks with their tags and durations
    And a player can request part of each track for playback
