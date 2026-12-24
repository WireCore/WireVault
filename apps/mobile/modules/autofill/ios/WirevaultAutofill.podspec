Pod::Spec.new do |s|
  s.name           = 'WirevaultAutofill'
  s.version        = '0.1.0'
  s.summary        = 'The app side of the iOS credential provider (unverified: no Mac).'
  s.author         = 'WireCore GmbH'
  s.homepage       = 'https://wirecore.net'
  s.license        = 'AGPL-3.0-only'
  s.platforms      = { :ios => '15.1' }
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '*.swift'
end
