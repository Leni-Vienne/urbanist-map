import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

from osm_resources import memory_peaks, phase_resources, record_command, summarize


HELPER = Path(__file__).with_name('osm_resources.py')


class ResourceAccountingTest(unittest.TestCase):
    def test_summary_sums_cpu_but_takes_largest_process_memory_peak(self):
        with tempfile.NamedTemporaryFile(mode='w') as output:
            for row in [{'started': 10}, {'cpu_seconds': 5, 'max_process_rss_bytes': 100},
                        {'cpu_seconds': 7, 'max_process_rss_bytes': 200}]:
                output.write(json.dumps(row) + '\n')
            output.flush()
            with patch('osm_resources.time.perf_counter', return_value=20):
                fields = summarize(output.name)
        self.assertEqual(10, fields['duration_seconds'])
        self.assertEqual(12, fields['cpu_seconds'])
        self.assertEqual(120, fields['avg_cpu_percent'])
        self.assertEqual(200, fields['max_process_rss_bytes'])

    def test_summary_takes_the_cgroup_peak_across_commands(self):
        # systemd reports the unit peak, which counts every process and the page cache,
        # so the summary must not take the largest single process instead.
        with tempfile.NamedTemporaryFile(mode='w') as output:
            for row in [{'started': 10},
                        {'cpu_seconds': 1, 'max_process_rss_bytes': 300,
                         'max_cgroup_memory_bytes': 500, 'max_cgroup_anon_bytes': 300,
                         'max_cgroup_file_bytes': 200},
                        {'cpu_seconds': 1, 'max_process_rss_bytes': 250,
                         'max_cgroup_memory_bytes': 400, 'max_cgroup_anon_bytes': 350,
                         'max_cgroup_file_bytes': 50}]:
                output.write(json.dumps(row) + '\n')
            output.flush()
            with patch('osm_resources.time.perf_counter', return_value=20):
                fields = summarize(output.name)
        self.assertEqual(500, fields['max_cgroup_memory_bytes'])
        self.assertEqual(350, fields['max_cgroup_anon_bytes'])
        self.assertEqual(200, fields['max_cgroup_file_bytes'])

    def test_memory_peaks_split_the_cgroup_total(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'memory.current').write_text('4096\n')
            (root / 'memory.stat').write_text('anon 2048\nfile 1024\nkernel_stack 1024\n')
            with patch('osm_resources.cgroup_path', return_value=root):
                self.assertEqual({'max_cgroup_memory_bytes': 4096,
                                  'max_cgroup_anon_bytes': 2048,
                                  'max_cgroup_file_bytes': 1024}, memory_peaks())

    def test_unreadable_cgroup_is_not_an_error(self):
        with patch('osm_resources.cgroup_path', return_value=None):
            self.assertEqual({}, memory_peaks())
        with patch('osm_resources.cgroup_path', return_value=Path('/nonexistent')):
            self.assertEqual({}, memory_peaks())

    def test_python_phase_reports_cpu_delta_and_current_rss_separately_from_lifetime_peak(self):
        start = {'cpu_seconds': 10, 'rss_bytes': 200, 'process_peak_rss_bytes': 300}
        end = {'cpu_seconds': 13, 'rss_bytes': 100, 'process_peak_rss_bytes': 300}
        with patch('osm_resources.process_snapshot', return_value=end):
            fields = phase_resources(start, 2)
        self.assertEqual(3, fields['cpu_seconds'])
        self.assertEqual(150, fields['avg_cpu_percent'])
        self.assertEqual(200, fields['rss_start_bytes'])
        self.assertEqual(100, fields['rss_end_bytes'])
        self.assertEqual(300, fields['process_peak_rss_bytes'])

    def test_parallel_records_include_cpu_and_memory_of_waited_grandchildren(self):
        # Each command waits for a CPU/memory-consuming grandchild. The two
        # independent recorders append concurrently to a shared phase file.
        work = '''import time
payload = bytearray(24 * 1024 * 1024)
started = time.process_time()
while time.process_time() - started < 0.08:
    pass
'''
        parent = f'import subprocess, sys; subprocess.run([sys.executable, "-c", {work!r}], check=True)'
        path = subprocess.check_output([sys.executable, str(HELPER), 'start'], text=True).strip()
        self.addCleanup(os.unlink, path)
        workers = [subprocess.Popen([sys.executable, str(HELPER), 'record', path,
                                     sys.executable, '-c', parent]) for _ in range(2)]
        for worker in workers:
            self.assertEqual(0, worker.wait(timeout=20))
        rows = Path(path).read_text().splitlines()
        self.assertEqual(3, len(rows))
        fields = summarize(path)
        self.assertGreaterEqual(fields['cpu_seconds'], 0.16)
        self.assertGreaterEqual(fields['max_process_rss_bytes'], 24 * 1024 * 1024)
        self.assertGreater(fields['avg_cpu_percent'], 0)

    def test_running_command_reports_the_cgroup_peak_where_readable(self):
        if memory_peaks() == {}:
            self.skipTest('no readable cgroup v2 in this environment')
        path = subprocess.check_output([sys.executable, str(HELPER), 'start'], text=True).strip()
        self.addCleanup(os.unlink, path)
        subprocess.run([sys.executable, str(HELPER), 'record', path,
                        sys.executable, '-c', 'pass'], check=True)
        row = json.loads(Path(path).read_text().splitlines()[1])
        self.assertGreater(row['max_cgroup_memory_bytes'], 0)
        self.assertIn('max_cgroup_anon_bytes', row)
        self.assertIn('max_cgroup_file_bytes', row)

    def test_recorder_keeps_sampling_while_the_command_runs(self):
        # A peak taken only at the end would miss memory freed before exit; the
        # recorder must keep sampling and keep the maximum it saw.
        samples = []
        def fake_peaks():
            samples.append(10 * (len(samples) + 1))
            return {'max_cgroup_memory_bytes': samples[-1],
                    'max_cgroup_anon_bytes': 1, 'max_cgroup_file_bytes': 1}

        with tempfile.NamedTemporaryFile(mode='w') as output:
            output.write(json.dumps({'started': 0}) + '\n')
            output.flush()
            with patch('osm_resources.memory_peaks', fake_peaks), \
                    patch('osm_resources.SAMPLE_SECONDS', 0.02):
                self.assertEqual(0, record_command(
                    output.name, [sys.executable, '-c', 'import time; time.sleep(0.1)']))
            row = json.loads(Path(output.name).read_text().splitlines()[1])
        self.assertGreater(len(samples), 2)
        self.assertEqual(max(samples), row['max_cgroup_memory_bytes'])
        self.assertEqual(1, row['max_cgroup_anon_bytes'])

    def test_failed_command_keeps_its_exit_code_and_resources(self):
        path = subprocess.check_output([sys.executable, str(HELPER), 'start'], text=True).strip()
        self.addCleanup(os.unlink, path)
        result = subprocess.run([sys.executable, str(HELPER), 'record', path,
                                 sys.executable, '-c', 'raise SystemExit(17)'])
        self.assertEqual(17, result.returncode)
        self.assertIn('cpu_seconds', summarize(path))
        self.assertGreater(summarize(path)['max_process_rss_bytes'], 0)

    def test_launch_errors_preserve_shell_exit_codes(self):
        with tempfile.TemporaryDirectory() as directory:
            blocked = Path(directory) / 'not-executable'
            blocked.write_text('cannot execute')
            for command, expected in [(str(blocked), 126), (str(blocked) + '-missing', 127)]:
                with self.subTest(command=command):
                    path = subprocess.check_output([sys.executable, str(HELPER), 'start'], text=True).strip()
                    self.addCleanup(os.unlink, path)
                    result = subprocess.run([sys.executable, str(HELPER), 'record', path, command],
                                            capture_output=True, text=True)
                    self.assertEqual(expected, result.returncode)
                    self.assertIn('Error:', result.stderr)


if __name__ == '__main__':
    unittest.main()
