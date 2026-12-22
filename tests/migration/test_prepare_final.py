import pathlib, subprocess, sys, tempfile, unittest

GEN=pathlib.Path(__file__).parents[2]/'scripts/migration/prepare-final-restore.py'
class FinalRestoreManifestTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.tmp.name)
  schema='ALTER TABLE public.alpha OWNER TO postgres;\n';(self.root/'base').write_text(schema);(self.root/'final').write_text(schema)
  (self.root/'toc').write_text('1; 0 0 TABLE DATA public alpha postgres\n2; 0 0 TABLE DATA public beta postgres\n')
  self.defaults=''.join('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon;\n' for _ in range(24))
 def tearDown(self):self.tmp.cleanup()
 def run_generator(self,alpha_rows):
  raw='COPY public.alpha (id) FROM stdin;\n'+''.join(str(i)+'\n' for i in range(alpha_rows))+'\\.\nCOPY public.beta (id) FROM stdin;\n1\n\\.\n'+self.defaults
  (self.root/'raw').write_text(raw)
  return subprocess.run([sys.executable,str(GEN),*[str(self.root/x) for x in ('base','final','toc','raw','output')]],capture_output=True,text=True)
 def test_dynamic_counts_change_with_final_snapshot(self):
  self.assertEqual(self.run_generator(2).returncode,0);s=(self.root/'output').read_text();self.assertIn("VALUES ('alpha',2)",s);self.assertIn("VALUES ('beta',1)",s)
  self.assertEqual(self.run_generator(3).returncode,0);s=(self.root/'output').read_text();self.assertIn("VALUES ('alpha',3)",s);self.assertNotIn('7801',s)
 def test_schema_or_owner_changes_fail_closed(self):
  (self.root/'final').write_text('ALTER TABLE public.alpha OWNER TO other;\n');self.assertNotEqual(self.run_generator(1).returncode,0)
 def test_new_sequences_fail_closed(self):
  (self.root/'toc').write_text((self.root/'toc').read_text()+'3; 0 0 SEQUENCE SET public sample postgres\n');self.assertNotEqual(self.run_generator(1).returncode,0)
if __name__=='__main__':unittest.main()
