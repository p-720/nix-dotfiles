-- Decode the given image files through gdk-pixbuf at bar icon size, the same
-- call the bar's icon getter makes (pixbufNewFromFileAtScale 18).
--
-- A theme icon that "exists" but cannot be decoded renders as an empty slot, so
-- decoding is the half worth pinning: existence is the cheap half that keeps
-- passing. No display needed -- GDK_PIXBUF_MODULE_FILE picks the loaders, and no
-- icon-theme lookup is involved.
import Control.Exception (SomeException, evaluate, try)
import Control.Monad (unless)
import GI.GdkPixbuf.Objects.Pixbuf (Pixbuf, pixbufNewFromFileAtScale)
import System.Environment (getArgs, lookupEnv)
import System.Exit (exitFailure)

main :: IO ()
main = do
  paths <- getArgs
  cache <- lookupEnv "GDK_PIXBUF_MODULE_FILE"
  putStrLn $ "GDK_PIXBUF_MODULE_FILE=" ++ show cache
  oks <- mapM tryLoad paths
  unless (and oks) exitFailure

tryLoad :: FilePath -> IO Bool
tryLoad path = do
  r <- try (evaluate =<< pixbufNewFromFileAtScale path 18 18 True) :: IO (Either SomeException (Maybe Pixbuf))
  case r of
    Left err -> putStrLn ("FAIL " ++ path ++ " : " ++ show err) >> pure False
    Right Nothing -> putStrLn ("NOTHING " ++ path) >> pure False
    Right (Just _) -> putStrLn ("OK " ++ path) >> pure True
