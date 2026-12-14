import 'package:flutter_test/flutter_test.dart';
import 'package:hdx_mobile/utils/app_assets.dart';

void main() {
  test('doctorPortraitFor is stable for the same id and name', () {
    const id = 'doc-klaus-becker';
    const name = 'Dr. Klaus Becker';
    final first = AppAssets.doctorPortraitFor(id, doctorName: name);
    expect(first, AppAssets.doctorPortraitFor(id, doctorName: name));
    expect(AppAssets.doctorAvatarsMale, contains(first));
  });

  test('women get female illustrations, men get male ones', () {
    expect(
      AppAssets.doctorAvatarsFemale,
      contains(AppAssets.doctorPortraitFor('a', doctorName: 'Dr. Sarah Müller')),
    );
    expect(
      AppAssets.doctorAvatarsFemale,
      contains(AppAssets.doctorPortraitFor('b', doctorName: 'Dr. Anna Weber')),
    );
    expect(
      AppAssets.doctorAvatarsMale,
      contains(AppAssets.doctorPortraitFor('c', doctorName: 'Dr. Michael Schmidt')),
    );
  });

  test('demo builds: demo doctors each get a distinct face of the right gender', () {
    const women = ['Haya Essa', 'Katharina Mühlberger'];
    const men = ['Robert Lange', 'Harald Peter'];
    final faces = <String>{
      AppAssets.doctorPortraitFor('id-nour', doctorName: 'Nour Akil', demoFaces: true),
    };
    for (final n in women) {
      final f = AppAssets.doctorPortraitFor('id-$n', doctorName: n, demoFaces: true);
      expect(AppAssets.doctorAvatarsFemale, contains(f), reason: n);
      faces.add(f);
    }
    for (final n in men) {
      final f = AppAssets.doctorPortraitFor('id-$n', doctorName: n, demoFaces: true);
      expect(AppAssets.doctorAvatarsMale, contains(f), reason: n);
      faces.add(f);
    }
    expect(faces, hasLength(5));
  });

  test('demo builds: Nour Akil wears the headscarf avatar; it is never picked at random', () {
    expect(
      AppAssets.doctorPortraitFor('x', doctorName: 'Dr. Nour Akil', demoFaces: true),
      AppAssets.doctorAvatarFemaleHijab,
    );
    expect(AppAssets.doctorPortraits, isNot(contains(AppAssets.doctorAvatarFemaleHijab)));
  });

  test('without the demo flag no doctor gets a fixed face by first name', () {
    // Default (no DEMO_DOCTOR_AVATARS in the env) and explicit false behave alike.
    for (final demoFaces in [null, false]) {
      final nour = AppAssets.doctorPortraitFor('x', doctorName: 'Dr. Nour Akil', demoFaces: demoFaces);
      expect(nour, isNot(AppAssets.doctorAvatarFemaleHijab));
      expect(AppAssets.doctorAvatarsFemale, contains(nour));
      // A face from the id hash, so two doctors with the same first name can differ.
      for (final id in ['real-1', 'real-2', 'real-3']) {
        expect(
          AppAssets.doctorPortraitFor(id, doctorName: 'Dr. Haya Beispiel', demoFaces: demoFaces),
          AppAssets.doctorAvatarsFemale[_hashIndex(id, AppAssets.doctorAvatarsFemale.length)],
        );
      }
    }
  });

  test('Harald and Frank get male faces', () {
    for (final n in ['Dr. Harald Peter', 'Dr. Frank Bier']) {
      expect(AppAssets.doctorAvatarsMale, contains(AppAssets.doctorPortraitFor('id-$n', doctorName: n)), reason: n);
    }
  });

  test('every avatar variant is a bundled asset path', () {
    for (final a in AppAssets.doctorPortraits) {
      expect(a, startsWith('assets/images/illustrations/doctor-avatar-'));
    }
    expect(AppAssets.doctorPortraits.toSet(), hasLength(8));
  });
}

/// Mirrors AppAssets._stableHash to check the face comes from the id.
int _hashIndex(String id, int n) {
  var hash = 0;
  for (final code in id.codeUnits) {
    hash = (hash * 31 + code) & 0x7fffffff;
  }
  return hash % n;
}
