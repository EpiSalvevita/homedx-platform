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

  test('demo doctors each get a distinct face of the right gender', () {
    const women = ['Haya Essa', 'Katharina Mühlberger'];
    const men = ['Epirot Alija', 'Hoan Nguyen', 'Robert Lange', 'Harald Peter'];
    final faces = <String>{
      AppAssets.doctorPortraitFor('id-nour', doctorName: 'Nour Akil'),
    };
    for (final n in women) {
      final f = AppAssets.doctorPortraitFor('id-$n', doctorName: n);
      expect(AppAssets.doctorAvatarsFemale, contains(f), reason: n);
      faces.add(f);
    }
    for (final n in men) {
      final f = AppAssets.doctorPortraitFor('id-$n', doctorName: n);
      expect(AppAssets.doctorAvatarsMale, contains(f), reason: n);
      faces.add(f);
    }
    expect(faces, hasLength(7));
  });

  test('Nour Akil wears the headscarf avatar; it is never picked at random', () {
    expect(
      AppAssets.doctorPortraitFor('x', doctorName: 'Dr. Nour Akil'),
      AppAssets.doctorAvatarFemaleHijab,
    );
    expect(AppAssets.doctorPortraits, isNot(contains(AppAssets.doctorAvatarFemaleHijab)));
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
